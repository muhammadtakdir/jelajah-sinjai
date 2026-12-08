require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const { Pool } = require('pg');
const { PrismaPg } = require('@prisma/adapter-pg');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// ==========================================
// SUI SDK SETUP (SUI gRPC v2)
// ==========================================
const { SuiGrpcClient } = require('@mysten/sui/grpc');
const { Ed25519Keypair } = require('@mysten/sui/keypairs/ed25519');
const { Transaction } = require('@mysten/sui/transactions');

const SUI_NETWORK = process.env.SUI_NETWORK || "testnet";
const SUI_RPC_URL =
  process.env.SUI_RPC_URL ||
  (SUI_NETWORK === "mainnet"
    ? "https://fullnode.mainnet.sui.io:443"
    : "https://fullnode.testnet.sui.io:443");
const suiClient = new SuiGrpcClient({
  network: SUI_NETWORK,
  baseUrl: SUI_RPC_URL,
});

let adminKeypair = null;
if (process.env.ADMIN_SECRET_KEY) {
  try {
    adminKeypair = Ed25519Keypair.fromSecretKey(process.env.ADMIN_SECRET_KEY);
    console.log("[SUI] Admin wallet loaded:", adminKeypair.toSuiAddress());
  } catch (e) {
    console.error("[SUI] Gagal memuat Admin Key:", e.message);
  }
}

const PASSPORT_PACKAGE_ID = "0x3732134993748c5f3d48edae049f45300444b51fab71a88bde0f82c9e3c45c6e";
const PASSPORT_MODULE = "passport";

async function mintPassport(userId, name, recipientAddress) {
  if (!adminKeypair || !recipientAddress) return null;
  try {
    console.log(`[PASSPORT] Minting for ${name} (${recipientAddress})...`);
    const tx = new Transaction();
    tx.moveCall({
      target: `${PASSPORT_PACKAGE_ID}::${PASSPORT_MODULE}::mint`,
      arguments: [
        tx.pure.string(name),
        tx.pure.address(recipientAddress)
      ]
    });
    tx.setGasBudget(10000000);

    const result = await suiClient.signAndExecuteTransaction({
      signer: adminKeypair,
      transaction: tx,
      include: { effects: true }
    });

    const executedTx = result.$kind === 'Transaction' ? result.Transaction : null;
    if (executedTx && executedTx.status?.success && executedTx.effects) {
      const changedObjects = executedTx.effects.changedObjects || [];
      const passportObj =
        changedObjects.find(
          (obj) =>
            obj.idOperation === 'Created' &&
            obj.outputOwner?.$kind === 'AddressOwner' &&
            obj.outputOwner.AddressOwner.toLowerCase() === recipientAddress.toLowerCase()
        ) || changedObjects.find((obj) => obj.idOperation === 'Created');
      const passportId = passportObj ? passportObj.objectId : null;
      
      if (passportId) {
        await prisma.user.update({
          where: { id: userId },
          data: { passportObjectId: passportId }
        });
        console.log(`[PASSPORT] Minted successfully: ${passportId}`);
        return passportId;
      }
    }
    return null;
  } catch (err) {
    console.error("[PASSPORT] Mint error:", err.message);
    return null;
  }
}

async function addStampToPassport(passportId, locationId, locationName) {
  if (!adminKeypair || !passportId) return null;
  try {
    console.log(`[PASSPORT] Adding stamp for ${locationName} to ${passportId}...`);
    const tx = new Transaction();
    tx.moveCall({
      target: `${PASSPORT_PACKAGE_ID}::${PASSPORT_MODULE}::add_stamp`,
      arguments: [
        tx.object(passportId),
        tx.pure.u64(locationId),
        tx.pure.string(locationName),
        tx.pure.u64(Date.now())
      ]
    });
    tx.setGasBudget(10000000);

    const result = await suiClient.signAndExecuteTransaction({
      signer: adminKeypair,
      transaction: tx,
      include: { effects: true }
    });

    const isSuccess = result.$kind === 'Transaction' && Boolean(result.Transaction?.status?.success);
    console.log(`[PASSPORT] Stamp result: ${isSuccess ? 'success' : 'failed'}`);
    return isSuccess;
  } catch (err) {
    console.error("[PASSPORT] Stamp error:", err.message);
    return false;
  }
}

// ==========================================
// DATABASE & SERVER SETUP
// ==========================================
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });
const app = express();
const PORT = 3000;

app.set('trust proxy', 1);

const ENV_ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

function isAllowedCorsOrigin(origin) {
  if (!origin) return true;
  if (ENV_ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname.endsWith('.sinjaikab.go.id') ||
        parsed.hostname === 'sinjaikab.go.id' ||
        parsed.hostname.endsWith('.vercel.app'))
    ) {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
  } catch (_) {}
  return false;
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedCorsOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  })
);
app.use(express.json({ limit: '256kb' }));
app.use(
  '/uploads',
  express.static(path.join(__dirname, 'uploads'), {
    dotfiles: 'deny',
    index: false,
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox");
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  })
);

// ==========================================
// SECURITY HELPERS (RATE LIMIT, SANITIZERS, ERRORS)
// ==========================================
function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now > entry.resetAt) hits.delete(key);
    }
  }, Math.min(windowMs, 60_000));
  if (typeof timer.unref === 'function') timer.unref();

  return (req, res, next) => {
    const key = req.user?.id ? `u:${req.user.id}` : `ip:${req.ip || 'unknown'}`;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ error: message });
    }
    next();
  };
}

const apiLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 180,
  message: 'Terlalu banyak permintaan. Coba lagi sebentar.',
});
const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  message: 'Terlalu banyak aktivitas. Harap tunggu sebentar.',
});
const uploadLimiter = createRateLimiter({
  windowMs: 300_000,
  max: 15,
  message: 'Batas unggah foto tercapai. Silakan tunggu beberapa menit.',
});
const sponsorLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  message: 'Terlalu banyak permintaan sponsor transaksi.',
});

app.use('/api', apiLimiter);

function safeServerError(res, err, context, publicMsg = 'Terjadi kesalahan internal pada server') {
  console.error(context, err);
  return res.status(500).json({ error: publicMsg });
}

function parsePositiveInt(raw) {
  const n = Number.parseInt(String(raw), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function isValidSuiAddr(addr) {
  return typeof addr === 'string' && /^0x[a-fA-F0-9]{64}$/.test(addr);
}

function isValidTxDigest(digest) {
  return typeof digest === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(digest);
}

function sanitizeText(val, maxLen = 1000) {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

const BAD_WORDS = [
  'anjing', 'babi', 'bangsat', 'tolol', 'goblok', 'idiot', 'kontol', 'memek',
  'porn', 'sex', 'judi', 'slot', 'gacor', 'casino', 'penipu', 'fuck', 'shit', 'asshole'
];
const AD_WORDS = [
  'cek ig kami', 'jual murah', 'promo slot', 'kunjungi link', 'berlangganan sekarang',
  'gratis ongkir', 'wa ke', 'whatsapp kami'
];

function validateServerContent(raw, maxLen = 1000, allowEmpty = false) {
  const clean = sanitizeText(raw, maxLen);
  if (!clean) {
    return allowEmpty ? { valid: true, clean: '' } : { valid: false, error: 'Konten tidak boleh kosong.' };
  }
  const lower = clean.toLowerCase();
  if (BAD_WORDS.some((w) => lower.includes(w))) {
    return { valid: false, error: 'Konten mengandung kata-kata yang melanggar etika.' };
  }
  if (AD_WORDS.some((w) => lower.includes(w))) {
    return { valid: false, error: 'Konten terdeteksi sebagai iklan atau spam.' };
  }
  return { valid: true, clean };
}

// Perlindungan Data Pribadi (UU PDP): redaksi NIK, No. Telepon/WA Indonesia, Email, dan penyamaran nama publik
function redactPII(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL DISAMARKAN]')
    .replace(/\b\d{16}\b/g, '[NIK DISAMARKAN]')
    .replace(/(?:\+62|62|0)[\s.-]*8[1-9](?:[\s.-]*\d){6,11}\b/g, '[NO. KONTAK DISAMARKAN]');
}

function maskDisplayName(rawName, fallback = 'Warga Sinjai') {
  let clean = sanitizeText(rawName, 80);
  if (!clean) return fallback;
  if (clean.includes('@')) {
    clean = clean.split('@')[0].trim();
  }
  if (!clean) return fallback;
  const words = clean.split(/\s+/).filter(Boolean).slice(0, 2);
  if (words.length === 0) return fallback;
  return words
    .map((word) => (word.length <= 2 ? `${word[0]}***` : `${word.slice(0, 2)}***`))
    .join(' ');
}

function sanitizeMediaUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\/uploads\/[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(trimmed) && !trimmed.includes('..')) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    if (
      u.protocol === 'https:' &&
      u.hostname === 'db.sinjaikab.go.id' &&
      /^\/wisata\/uploads\/[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(u.pathname) &&
      !u.pathname.includes('..')
    ) {
      return u.pathname.replace(/^\/wisata/, '');
    }
  } catch (_) {}
  return null;
}

const PUBLIC_USER_SELECT = {
  id: true,
  suiAddress: true,
  passportObjectId: true,
  nama: true,
  totalCheckIn: true,
  createdAt: true,
};

// ==========================================
// AUTH & ADMIN UTILS (WEB3AUTH READY)
// ==========================================
const EXTRA_ADMINS = (process.env.ADMIN_GOOGLE_SUBS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const ADMIN_GOOGLE_SUBS = [
  "kilas.kareba@gmail.com",
  "108894884918420715569",
  "muhammad.takdir@gmail.com",
  ...EXTRA_ADMINS,
];
const ADMIN_SET_LOWER = new Set(ADMIN_GOOGLE_SUBS.map((s) => s.toLowerCase()));

function isAdminRequest(req) {
  if (!req.googleUser) return false;
  const candidates = [
    req.googleUser.sub,
    req.googleUser.userId,
    req.googleUser.verifierId,
    req.googleUser.email,
  ]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  return candidates.some((c) => ADMIN_SET_LOWER.has(c));
}

const JWKS_URLS = [
  'https://api.web3auth.io/citadel-service/.well-known/jwks.json',
  'https://api-auth.web3auth.io/jwks',
  'https://authjs.web3auth.io/jwks',
  'https://api-develop.web3auth.io/citadel-service/.well-known/jwks.json',
  'https://api-develop.web3auth.io/auth-service/jwks'
];

const signingKeyCache = new Map();
let lastJwksFetchAt = 0;
let inFlightJwksPromise = null;

async function refreshSigningKeys(force = false) {
  if (inFlightJwksPromise) return inFlightJwksPromise;
  if (!force && signingKeyCache.size > 0 && Date.now() - lastJwksFetchAt < 15_000) {
    return;
  }

  inFlightJwksPromise = (async () => {
    try {
      const results = await Promise.allSettled(
        JWKS_URLS.map(async (url) => {
          const res = await fetch(url, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(6000)
          });
          if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
          return res.json();
        })
      );

      let loadedCount = 0;
      for (const r of results) {
        if (r.status !== 'fulfilled' || !r.value || !Array.isArray(r.value.keys)) continue;
        for (const jwk of r.value.keys) {
          if (!jwk || !jwk.kid) continue;
          try {
            const pem = crypto
              .createPublicKey({ key: jwk, format: 'jwk' })
              .export({ type: 'spki', format: 'pem' });
            signingKeyCache.set(jwk.kid, pem);
            loadedCount++;
          } catch (_) {}
        }
      }

      if (loadedCount > 0) {
        lastJwksFetchAt = Date.now();
      }
    } catch (e) {
      console.error('[AUTH] JWKS refresh error:', e.message);
    } finally {
      inFlightJwksPromise = null;
    }
  })();

  return inFlightJwksPromise;
}

refreshSigningKeys(true).catch(() => {});
const jwksRefreshTimer = setInterval(() => {
  refreshSigningKeys(true).catch(() => {});
}, 4 * 3600 * 1000);
if (typeof jwksRefreshTimer.unref === 'function') jwksRefreshTimer.unref();

function getKey(header, callback) {
  if (!header || !header.kid) {
    return callback(new Error('Missing JWT kid'));
  }
  const cached = signingKeyCache.get(header.kid);
  if (cached) {
    return callback(null, cached);
  }
  refreshSigningKeys(false)
    .then(() => {
      const pem = signingKeyCache.get(header.kid);
      if (pem) return callback(null, pem);
      return callback(new Error(`Unable to find a signing key that matches '${header.kid}'`));
    })
    .catch((err) => callback(err));
}

function buildJwtCandidateSubs(decoded) {
  return [...new Set(
    [decoded.sub, decoded.userId, decoded.verifierId, decoded.email]
      .filter((v) => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim())
  )];
}

const authenticateJWT = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: "Token diperlukan. Silakan login terlebih dahulu." });
  }

  const token = authHeader.slice(7).trim();
  if (!token || token === "undefined" || token === "null") {
    return res.status(401).json({ error: "Token tidak valid atau kosong" });
  }

  jwt.verify(token, getKey, { algorithms: ['ES256', 'RS256'] }, async (err, decoded) => {
    if (err || !decoded || typeof decoded !== 'object') {
      console.error("[AUTH] JWT Verification Error:", err?.message || 'invalid payload');
      return res.status(403).json({ error: "Sesi tidak valid atau telah berakhir. Silakan login ulang." });
    }

    const candidateSubs = buildJwtCandidateSubs(decoded);
    if (candidateSubs.length === 0) {
      return res.status(403).json({ error: "Token tidak memiliki identitas pengguna" });
    }

    try {
      const primarySub = candidateSubs[0];
      req.googleUser = {
        sub: primarySub,
        userId: typeof decoded.userId === 'string' ? decoded.userId.trim() : undefined,
        verifierId: typeof decoded.verifierId === 'string' ? decoded.verifierId.trim() : undefined,
        email: typeof decoded.email === 'string' ? decoded.email.trim() : undefined,
        name: sanitizeText(decoded.name || decoded.nickname || "Traveler", 80) || "Traveler"
      };

      // Cocokkan user berdasarkan seluruh klaim identitas terverifikasi (Web3Auth v9/v11)
      let user = await prisma.user.findFirst({
        where: { googleSub: { in: candidateSubs } },
        orderBy: { id: 'asc' }
      });

      if (!user) {
        user = await prisma.user.create({
          data: {
            googleSub: primarySub,
            nama: req.googleUser.name,
            suiAddress: null
          }
        });
      } else if (!user.suiAddress && req.body && isValidSuiAddr(req.body.suiAddress)) {
        const normalizedAddr = req.body.suiAddress.toLowerCase();
        const owner = await prisma.user.findUnique({ where: { suiAddress: normalizedAddr } });
        if (!owner) {
          user = await prisma.user.update({
            where: { id: user.id },
            data: { suiAddress: normalizedAddr }
          });
        }
      }

      req.user = user;
      next();
    } catch (dbErr) {
      return safeServerError(res, dbErr, "[AUTH] User Sync Error:", "User sync failed");
    }
  });
};

const adminOnly = (req, res, next) => {
  if (!isAdminRequest(req)) {
    return res.status(403).json({ error: "Akses khusus admin" });
  }
  next();
};

const optionalAuthenticateJWT = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }
  const token = authHeader.slice(7).trim();
  if (!token || token === "undefined" || token === "null") {
    return next();
  }

  jwt.verify(token, getKey, { algorithms: ['ES256', 'RS256'] }, async (err, decoded) => {
    if (err || !decoded || typeof decoded !== 'object') {
      return next();
    }
    const candidateSubs = buildJwtCandidateSubs(decoded);
    if (candidateSubs.length === 0) return next();

    try {
      const user = await prisma.user.findFirst({
        where: { googleSub: { in: candidateSubs } },
        orderBy: { id: 'asc' }
      });
      if (user) {
        req.user = user;
        req.googleUser = {
          sub: candidateSubs[0],
          userId: typeof decoded.userId === 'string' ? decoded.userId.trim() : undefined,
          verifierId: typeof decoded.verifierId === 'string' ? decoded.verifierId.trim() : undefined,
          email: typeof decoded.email === 'string' ? decoded.email.trim() : undefined,
          name: sanitizeText(decoded.name || decoded.nickname || "Traveler", 80) || "Traveler"
        };
      }
    } catch (_) {
      // Abaikan error opsional agar akses publik tetap berjalan
    }
    return next();
  });
};

// HELPER: Log User Activity
async function logActivity(userId, type, details = null) {
  try {
    await prisma.activityLog.create({
      data: {
        userId,
        type,
        details: typeof details === 'object' ? JSON.stringify(details) : details
      }
    });
    console.log(`[LOG] Recorded ${type} for userId ${userId}`);
  } catch (err) {
    console.error("[LOG] Failed to log activity:", err);
  }
}

// ==========================================
// ENDPOINTS: UPLOAD & LOKASI
// ==========================================
const ALLOWED_IMAGE_MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

function verifyImageMagicBytes(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    if (bytesRead < 4) return false;
    // JPEG
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    // PNG
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
    // GIF87a / GIF89a
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
    // WEBP (RIFF....WEBP)
    if (
      bytesRead >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

// Hapus metadata EXIF/GPS/XMP/IPTC pada file JPEG, PNG, dan WEBP demi privasi pelapor
function stripImageMetadataBuffer(buf) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return buf;

    // 1. JPEG
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      const parts = [buf.subarray(0, 2)];
      let pos = 2;
      while (pos < buf.length) {
        if (buf[pos] !== 0xff) break;
        const markerStart = pos;
        while (pos < buf.length && buf[pos] === 0xff) pos++;
        if (pos >= buf.length) break;
        const marker = buf[pos];
        pos++;

        if (marker === 0xd9) {
          parts.push(Buffer.from([0xff, 0xd9]));
          return Buffer.concat(parts);
        }
        if (marker === 0xda) {
          parts.push(buf.subarray(markerStart));
          return Buffer.concat(parts);
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
          parts.push(Buffer.from([0xff, marker]));
          continue;
        }
        if (pos + 2 > buf.length) return buf;
        const segLen = buf.readUInt16BE(pos);
        if (segLen < 2 || pos + segLen > buf.length) return buf;

        // APP1 (EXIF/GPS/XMP), APP12, APP13 (IPTC/Photoshop), COM
        const shouldStrip = marker === 0xe1 || marker === 0xec || marker === 0xed || marker === 0xfe;
        if (!shouldStrip) {
          parts.push(buf.subarray(markerStart, pos + segLen));
        }
        pos += segLen;
      }
      return parts.length > 1 ? Buffer.concat(parts) : buf;
    }

    // 2. PNG
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
      const parts = [buf.subarray(0, 8)];
      const stripTypes = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
      let pos = 8;
      while (pos + 12 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
        const chunkEnd = pos + 12 + len;
        if (chunkEnd > buf.length) return buf;
        if (!stripTypes.has(type)) {
          parts.push(buf.subarray(pos, chunkEnd));
        }
        pos = chunkEnd;
        if (type === 'IEND') break;
      }
      return Buffer.concat(parts);
    }

    // 3. WEBP
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunks = [];
      let pos = 12;
      while (pos + 8 <= buf.length) {
        const fourCC = buf.subarray(pos, pos + 4).toString('ascii');
        const chunkSize = buf.readUInt32LE(pos + 4);
        const paddedSize = chunkSize + (chunkSize % 2);
        const chunkEnd = pos + 8 + paddedSize;
        if (chunkEnd > buf.length) return buf;

        if (fourCC !== 'EXIF' && fourCC !== 'XMP ') {
          const chunkSlice = Buffer.from(buf.subarray(pos, chunkEnd));
          if (fourCC === 'VP8X' && chunkSize >= 10) {
            chunkSlice[8] &= ~0x0c; // Bersihkan flag EXIF (bit 3) & XMP (bit 2)
          }
          chunks.push(chunkSlice);
        }
        pos = chunkEnd;
      }
      const body = Buffer.concat(chunks);
      const header = Buffer.alloc(12);
      header.write('RIFF', 0, 'ascii');
      header.writeUInt32LE(4 + body.length, 4);
      header.write('WEBP', 8, 'ascii');
      return Buffer.concat([header, body]);
    }

    return buf;
  } catch (_) {
    return buf;
  }
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname, 'uploads')),
  filename: (req, file, cb) => {
    const ext = ALLOWED_IMAGE_MIME_TO_EXT[file.mimetype] || '.jpg';
    cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const allowedExts = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
    if (!ALLOWED_IMAGE_MIME_TO_EXT[file.mimetype] || !allowedExts.has(ext)) {
      return cb(new Error('Format file harus berupa gambar JPG, PNG, WEBP, atau GIF'));
    }
    cb(null, true);
  }
});

app.post('/api/upload', authenticateJWT, uploadLimiter, (req, res) => {
  upload.single('foto')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Gagal mengunggah gambar' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Tidak ada file yang diunggah' });
    }
    if (!verifyImageMagicBytes(req.file.path)) {
      await fs.promises.unlink(req.file.path).catch(() => {});
      return res.status(400).json({ error: 'Isi file bukan gambar yang valid' });
    }
    try {
      const rawBuf = await fs.promises.readFile(req.file.path);
      const cleanBuf = stripImageMetadataBuffer(rawBuf);
      if (cleanBuf.length !== rawBuf.length || !cleanBuf.equals(rawBuf)) {
        await fs.promises.writeFile(req.file.path, cleanBuf);
      }
    } catch (stripErr) {
      console.error('[UPLOAD] EXIF strip warning:', stripErr.message);
    }
    res.json({ url: `/uploads/${req.file.filename}` });
  });
});

app.get('/api/lokasi', async (req, res) => {
  try {
    const { page, limit, category, search, all } = req.query;
    const where = {};
    if (all !== 'true') {
      where.isVerified = true;
    }
    if (category && typeof category === 'string') {
      where.kategori = sanitizeText(category, 80);
    }
    if (search && typeof search === 'string') {
      const cleanSearch = sanitizeText(search, 100);
      if (cleanSearch) {
        where.OR = [
          { nama: { contains: cleanSearch, mode: 'insensitive' } },
          { deskripsi: { contains: cleanSearch, mode: 'insensitive' } }
        ];
      }
    }

    if (page !== undefined && limit !== undefined) {
      const p = Math.max(1, parsePositiveInt(page) || 1);
      const l = Math.min(100, Math.max(1, parsePositiveInt(limit) || 20));
      const skip = (p - 1) * l;

      const lokasi = await prisma.lokasiWisata.findMany({
        where,
        skip,
        take: l,
        orderBy: { createdAt: 'desc' }
      });
      return res.json(lokasi);
    }

    const lokasi = await prisma.lokasiWisata.findMany({
      where,
      take: 500,
      orderBy: { createdAt: 'desc' }
    });
    res.json(lokasi);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/lokasi:');
  }
});

app.get('/api/lokasi/:id', optionalAuthenticateJWT, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const lokasi = await prisma.lokasiWisata.findUnique({
      where: { id: lokasiId },
      include: {
        _count: { select: { likes: true, comments: true, checkIns: true } },
        owner: { select: { nama: true, suiAddress: true } },
        likes: { select: { userId: true, user: { select: { suiAddress: true } } } },
        comments: {
          where: { parentId: null, isHidden: false },
          orderBy: { waktu: 'desc' },
          include: {
            user: { select: { nama: true } },
            replies: {
              where: { isHidden: false },
              orderBy: { waktu: 'asc' },
              include: { user: { select: { nama: true } } }
            }
          }
        },
        checkIns: {
          where: { isHidden: false },
          orderBy: { waktu: 'desc' },
          take: 10,
          include: {
            user: { select: { nama: true, suiAddress: true } },
            likes: { select: { userId: true, user: { select: { suiAddress: true } } } },
            _count: { select: { likes: true } }
          }
        }
      }
    });
    if (!lokasi) return res.status(404).json({ error: 'Lokasi tidak ditemukan' });

    let pendingClaim = null;
    if (req.user) {
      pendingClaim = await prisma.claimRequest.findFirst({
        where: { lokasiId, userId: req.user.id, status: 'pending' },
        select: { id: true }
      });
    }

    const viewerId = req.user ? req.user.id : null;
    const isOwner = Boolean(viewerId && lokasi.ownerId === viewerId);
    const isLikedByMe = Boolean(viewerId && lokasi.likes.some((l) => l.userId === viewerId));

    const safePayload = {
      ...lokasi,
      isOwner,
      isLikedByMe,
      myClaimStatus: pendingClaim ? 'pending' : null,
      likes: lokasi.likes.map((l) => ({ user: l.user })),
      comments: lokasi.comments.map((cm) => ({
        ...cm,
        text: redactPII(cm.text),
        replies: (cm.replies || []).map((rp) => ({
          ...rp,
          text: redactPII(rp.text),
        })),
      })),
      checkIns: lokasi.checkIns.map((ci) => ({
        ...ci,
        komentar: ci.komentar ? redactPII(ci.komentar) : ci.komentar,
        isLikedByMe: Boolean(viewerId && ci.likes.some((l) => l.userId === viewerId)),
        likes: ci.likes.map((l) => ({ user: l.user })),
      })),
    };

    res.json(safePayload);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/lokasi/:id:');
  }
});

app.post('/api/lokasi', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const isAdmin = isAdminRequest(req);
    const nameCheck = validateServerContent(req.body.nama, 150, false);
    if (!nameCheck.valid) return res.status(400).json({ error: nameCheck.error });

    const descCheck = validateServerContent(req.body.deskripsi || '', 2000, true);
    if (!descCheck.valid) return res.status(400).json({ error: descCheck.error });

    const kategoriClean = sanitizeText(req.body.kategori, 80) || 'Wisata Alam';
    const rawLat = Number(req.body.latitude);
    const rawLng = Number(req.body.longitude);
    const lat = Number.isFinite(rawLat) && rawLat >= -90 && rawLat <= 90 ? rawLat : 0;
    const lng = Number.isFinite(rawLng) && rawLng >= -180 && rawLng <= 180 ? rawLng : 0;

    const fotoClean = sanitizeMediaUrl(req.body.foto || req.body.fotoUtama);
    const galeriClean = Array.isArray(req.body.galeri)
      ? req.body.galeri.map(sanitizeMediaUrl).filter(Boolean).slice(0, 10)
      : [];

    const lokasi = await prisma.lokasiWisata.create({
      data: {
        nama: nameCheck.clean,
        kategori: kategoriClean,
        deskripsi: descCheck.clean,
        latitude: lat,
        longitude: lng,
        fotoUtama: fotoClean,
        galeri: galeriClean,
        suiAddress: req.user.suiAddress || null,
        isVerified: isAdmin
      }
    });
    await logActivity(req.user.id, "add_location", { name: lokasi.nama, status: isAdmin ? "auto-verified" : "pending" });
    res.json(lokasi);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/lokasi:');
  }
});

app.patch('/api/lokasi/:id', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const isAdmin = isAdminRequest(req);
    const existing = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!existing) return res.status(404).json({ error: "Not found" });

    if (!isAdmin && existing.ownerId !== req.user.id) return res.status(403).json({ error: "Denied" });

    if (isAdmin && req.body.status === 1) {
      const lat = Number(req.body.latitude ?? existing.latitude);
      const lng = Number(req.body.longitude ?? existing.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0 || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return res.status(400).json({ error: "Koordinat tidak valid. Admin harus memverifikasi koordinat (latitude & longitude) sebelum menyetujui lokasi agar muncul di peta." });
      }
    }

    const updateData = {};
    if (req.body.nama !== undefined) {
      const nc = validateServerContent(req.body.nama, 150, false);
      if (!nc.valid) return res.status(400).json({ error: nc.error });
      updateData.nama = nc.clean;
    }
    if (req.body.deskripsi !== undefined) {
      const dc = validateServerContent(req.body.deskripsi, 2000, true);
      if (!dc.valid) return res.status(400).json({ error: dc.error });
      updateData.deskripsi = dc.clean;
    }
    if (req.body.kategori !== undefined) {
      updateData.kategori = sanitizeText(req.body.kategori, 80) || existing.kategori;
    }
    if (req.body.foto !== undefined || req.body.fotoUtama !== undefined) {
      const f = sanitizeMediaUrl(req.body.foto || req.body.fotoUtama);
      if (f) updateData.fotoUtama = f;
    }
    if (Array.isArray(req.body.galeri)) {
      updateData.galeri = req.body.galeri.map(sanitizeMediaUrl).filter(Boolean).slice(0, 10);
    }
    if (isAdmin) {
      if (req.body.status !== undefined) updateData.isVerified = req.body.status === 1;
      const lat = Number(req.body.latitude ?? existing.latitude);
      const lng = Number(req.body.longitude ?? existing.longitude);
      if (Number.isFinite(lat) && lat >= -90 && lat <= 90) updateData.latitude = lat;
      if (Number.isFinite(lng) && lng >= -180 && lng <= 180) updateData.longitude = lng;
    }

    const updated = await prisma.lokasiWisata.update({
      where: { id: lokasiId },
      data: updateData
    });

    if (isAdmin && req.body.status === 1) {
      await logActivity(req.user.id, "approve_location", {
        location: updated.nama,
        adminName: req.user.nama || "Admin",
        adminWallet: req.user.suiAddress
      });
    } else {
      await logActivity(req.user.id, "edit_location", { name: updated.nama });
    }

    res.json(updated);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/lokasi/:id:');
  }
});

app.delete('/api/lokasi/:id', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const isAdmin = isAdminRequest(req);
    const existing = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!existing) return res.status(404).json({ error: "Not found" });

    if (!isAdmin && existing.ownerId !== req.user.id) return res.status(403).json({ error: "Denied" });

    await prisma.lokasiWisata.delete({ where: { id: lokasiId } });
    await logActivity(req.user.id, "delete_location", {
      name: existing.nama,
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json({ success: true });
  } catch (err) {
    return safeServerError(res, err, '[API] DELETE /api/lokasi/:id:');
  }
});

app.post('/api/lokasi/:id/unclaim', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const isAdmin = isAdminRequest(req);
    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!lokasi) return res.status(404).json({ error: "Not found" });
    if (!isAdmin && lokasi.ownerId !== req.user.id) return res.status(403).json({ error: "Denied" });

    await prisma.lokasiWisata.update({ where: { id: lokasiId }, data: { ownerId: null } });
    await logActivity(req.user.id, "unclaim_location", { name: lokasi.nama });
    res.json({ success: true });
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/lokasi/:id/unclaim:');
  }
});

// ==========================================
// ENDPOINTS: SOCIAL
// ==========================================

app.post('/api/lokasi/:id/like', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId }, select: { id: true } });
    if (!lokasi) return res.status(404).json({ error: 'Lokasi tidak ditemukan' });

    const existing = await prisma.locationLike.findUnique({ where: { userId_lokasiId: { userId: req.user.id, lokasiId } } });
    if (existing) {
      await prisma.locationLike.delete({ where: { id: existing.id } });
      await logActivity(req.user.id, "unlike_location", { id: lokasiId });
      res.json({ liked: false });
    } else {
      await prisma.locationLike.create({ data: { userId: req.user.id, lokasiId } });
      await logActivity(req.user.id, "like_location", { id: lokasiId });
      res.json({ liked: true });
    }
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/lokasi/:id/like:');
  }
});

app.post('/api/lokasi/:id/comment', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId }, select: { id: true } });
    if (!lokasi) return res.status(404).json({ error: 'Lokasi tidak ditemukan' });

    const contentCheck = validateServerContent(req.body.text, 1000, false);
    if (!contentCheck.valid) return res.status(400).json({ error: contentCheck.error });
    const cleanText = redactPII(contentCheck.clean);

    let effectiveParentId = null;
    if (req.body.parentId !== undefined && req.body.parentId !== null && req.body.parentId !== '') {
      const requestedParentId = parsePositiveInt(req.body.parentId);
      if (!requestedParentId) {
        return res.status(400).json({ error: 'ID komentar induk tidak valid' });
      }
      const parentComment = await prisma.comment.findUnique({ where: { id: requestedParentId } });
      if (!parentComment || parentComment.isHidden || parentComment.lokasiId !== lokasiId) {
        return res.status(400).json({ error: 'Komentar induk tidak ditemukan pada lokasi ini' });
      }
      effectiveParentId = parentComment.parentId || parentComment.id;
    }

    const comment = await prisma.comment.create({
      data: { userId: req.user.id, lokasiId, text: cleanText, parentId: effectiveParentId },
      include: { user: { select: { nama: true } } }
    });
    await logActivity(req.user.id, "comment", { id: lokasiId });
    res.json(comment);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/lokasi/:id/comment:');
  }
});

app.post('/api/checkin/:id/like', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const checkInId = parsePositiveInt(req.params.id);
    if (!checkInId) return res.status(400).json({ error: 'ID check-in tidak valid' });
    const userId = req.user.id;

    const targetCheckIn = await prisma.checkIn.findUnique({ where: { id: checkInId }, select: { id: true } });
    if (!targetCheckIn) return res.status(404).json({ error: 'Aktivitas check-in tidak ditemukan' });

    const existing = await prisma.checkInLike.findUnique({
      where: { userId_checkInId: { userId, checkInId } }
    });

    if (existing) {
      await prisma.checkInLike.delete({ where: { id: existing.id } });
      await logActivity(userId, "unlike_checkin", { id: checkInId });
      res.json({ liked: false });
    } else {
      await prisma.checkInLike.create({ data: { userId, checkInId } });
      await logActivity(userId, "like_checkin", { id: checkInId });
      res.json({ liked: true });
    }
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/checkin/:id/like:');
  }
});

app.post('/api/checkin', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.body.lokasiId);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const commentCheck = validateServerContent(req.body.komentar || '', 1000, true);
    if (!commentCheck.valid) return res.status(400).json({ error: commentCheck.error });

    const fotoClean = sanitizeMediaUrl(req.body.fotoUser);

    const lastCheckIn = await prisma.checkIn.findFirst({
      where: { userId: req.user.id, lokasiId },
      orderBy: { waktu: 'desc' }
    });

    if (lastCheckIn) {
      const diff = Date.now() - new Date(lastCheckIn.waktu).getTime();
      if (diff < 60 * 60 * 1000) {
        return res.status(429).json({ error: "Harap tunggu sebelum check-in lagi di lokasi ini." });
      }
    }

    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!lokasi) return res.status(404).json({ error: 'Lokasi tidak ditemukan' });

    const safeKomentar = commentCheck.clean ? redactPII(commentCheck.clean) : null;
    const record = await prisma.checkIn.create({
      data: { userId: req.user.id, lokasiId, fotoUser: fotoClean, komentar: safeKomentar }
    });
    await prisma.user.update({ where: { id: req.user.id }, data: { totalCheckIn: { increment: 1 } } });

    await logActivity(req.user.id, "checkin", { location: lokasi.nama, comment: safeKomentar || '' });

    if (req.user.passportObjectId) {
      addStampToPassport(req.user.passportObjectId, lokasi.id, lokasi.nama).catch((e) =>
        console.error("[PASSPORT] Async stamp error:", e)
      );
    }

    res.json(record);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/checkin:');
  }
});

app.patch('/api/checkin/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const checkInId = parsePositiveInt(req.params.id);
    if (!checkInId) return res.status(400).json({ error: 'ID check-in tidak valid' });

    const updated = await prisma.checkIn.update({
      where: { id: checkInId },
      data: { isHidden: Boolean(req.body.isHidden) }
    });
    await logActivity(req.user.id, "moderation_checkin", {
      id: checkInId,
      isHidden: Boolean(req.body.isHidden),
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/checkin/:id/hide:');
  }
});

app.patch('/api/comment/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const commentId = parsePositiveInt(req.params.id);
    if (!commentId) return res.status(400).json({ error: 'ID komentar tidak valid' });

    const updated = await prisma.comment.update({
      where: { id: commentId },
      data: { isHidden: Boolean(req.body.isHidden) }
    });
    await logActivity(req.user.id, "moderation_comment", {
      id: commentId,
      isHidden: Boolean(req.body.isHidden),
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/comment/:id/hide:');
  }
});

// ==========================================
// ENDPOINTS: USER & ACTIVITY
// ==========================================

app.post('/api/user', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const rawNewAddress = req.body.suiAddress;
    let targetAddress = req.user.suiAddress;

    if (rawNewAddress !== undefined && rawNewAddress !== null && rawNewAddress !== '') {
      if (!isValidSuiAddr(rawNewAddress)) {
        return res.status(400).json({ error: 'Format alamat wallet Sui tidak valid' });
      }
      const normalized = rawNewAddress.toLowerCase();
      if (!targetAddress || targetAddress.toLowerCase() !== normalized) {
        const existingOwner = await prisma.user.findUnique({ where: { suiAddress: normalized } });
        if (existingOwner && existingOwner.id !== req.user.id) {
          return res.status(409).json({ error: 'Alamat wallet sudah terdaftar pada akun lain' });
        }
        targetAddress = normalized;
      }
    }

    const currentAddress = req.user.suiAddress;

    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: { suiAddress: targetAddress },
      select: PUBLIC_USER_SELECT
    });

    if (user.suiAddress && !user.passportObjectId) {
      const passportId = await mintPassport(user.id, user.nama || "Traveler", user.suiAddress);
      if (passportId) user.passportObjectId = passportId;
    }

    if (targetAddress && targetAddress !== currentAddress) {
      await logActivity(user.id, "update_address", {
        old: currentAddress,
        new: targetAddress,
        reason: "web3auth_migration"
      });

      if (currentAddress) {
        const syncResult = await prisma.lokasiWisata.updateMany({
          where: { suiAddress: currentAddress },
          data: { suiAddress: targetAddress }
        });
        console.log(`[SYNC] Updated ${syncResult.count} locations for user ${user.id}`);
      }
    }

    await logActivity(user.id, "login", {
      name: user.nama,
      suiAddress: user.suiAddress,
      provider: "web3auth"
    });
    res.json(user);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/user:');
  }
});

app.get('/api/user/:suiAddress/riwayat', async (req, res) => {
  try {
    const { suiAddress } = req.params;
    if (!isValidSuiAddr(suiAddress)) {
      return res.json({ checkIns: [], totalCheckIn: 0 });
    }

    const data = await prisma.user.findUnique({
      where: { suiAddress: suiAddress.toLowerCase() },
      select: {
        ...PUBLIC_USER_SELECT,
        checkIns: {
          where: { isHidden: false },
          include: { lokasi: true },
          orderBy: { waktu: 'desc' }
        }
      }
    });

    if (data) return res.json(data);
    res.json({ checkIns: [], totalCheckIn: 0 });
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/user/:suiAddress/riwayat:');
  }
});

app.get('/api/user/:suiAddress/activity', authenticateJWT, async (req, res) => {
  try {
    const { date } = req.query;
    const { suiAddress } = req.params;

    let targetUserId = req.user.id;
    const isAdmin = isAdminRequest(req);
    if (isAdmin && suiAddress && suiAddress !== req.user.suiAddress && isValidSuiAddr(suiAddress)) {
      const otherUser = await prisma.user.findUnique({ where: { suiAddress: suiAddress.toLowerCase() } });
      if (otherUser) targetUserId = otherUser.id;
    }

    const whereClause = { userId: targetUserId };

    if (date) {
      const start = new Date(String(date));
      if (!isNaN(start.getTime())) {
        const end = new Date(start);
        end.setDate(end.getDate() + 1);
        whereClause.createdAt = { gte: start, lt: end };
      }
    }

    const activities = await prisma.activityLog.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: 500
    });
    res.json(activities);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/user/:suiAddress/activity:');
  }
});

app.get('/api/admin/user-activity/:email', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const query = sanitizeText(req.params.email, 120);
    if (!query) return res.status(400).json({ error: 'Parameter pencarian tidak valid' });

    const target = await prisma.user.findFirst({
      where: {
        OR: [
          { nama: { contains: query, mode: 'insensitive' } },
          { googleSub: query },
          { suiAddress: query.toLowerCase() }
        ]
      },
      select: PUBLIC_USER_SELECT
    });
    if (!target) return res.status(404).json({ error: "Not found" });
    const activities = await prisma.activityLog.findMany({
      where: { userId: target.id },
      orderBy: { createdAt: 'desc' },
      take: 500
    });
    res.json({ user: target, activities });
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/admin/user-activity:');
  }
});

app.post('/api/auth/logout', authenticateJWT, async (req, res) => {
  try {
    await logActivity(req.user.id, "logout");
    res.json({ success: true });
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/auth/logout:');
  }
});

// OTHER ENDPOINTS (Sponsor, Leaderboard, Notifications, Claims)
app.get('/api/leaderboard', async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      include: { _count: { select: { checkIns: true, ownedLocations: true } } }
    });
    const leaderboard = users
      .map((u) => ({
        id: u.id,
        nama: u.nama && u.nama.includes('@') ? maskDisplayName(u.nama, 'Traveler') : u.nama,
        suiAddress: u.suiAddress,
        points: (u._count.checkIns * 1) + (u._count.ownedLocations * 5),
        totalCheckIn: u._count.checkIns,
        locationCount: u._count.ownedLocations
      }))
      .sort((a, b) => b.points - a.points)
      .slice(0, 10);
    res.json(leaderboard);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/leaderboard:');
  }
});

app.get('/api/notifications', async (req, res) => {
  try {
    const data = await prisma.notification.findMany({ take: 10, orderBy: { createdAt: 'desc' } });
    res.json(data);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/notifications:');
  }
});

app.post('/api/notifications', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const titleCheck = validateServerContent(req.body.title, 150, false);
    if (!titleCheck.valid) return res.status(400).json({ error: titleCheck.error });
    const msgCheck = validateServerContent(req.body.message, 2000, false);
    if (!msgCheck.valid) return res.status(400).json({ error: msgCheck.error });
    const notifType = ['info', 'event', 'megaphone', 'promo'].includes(req.body.type) ? req.body.type : 'info';

    const notif = await prisma.notification.create({
      data: {
        title: titleCheck.clean,
        message: msgCheck.clean,
        type: notifType
      }
    });
    res.json(notif);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/notifications:');
  }
});

app.post('/api/sponsor', authenticateJWT, sponsorLimiter, async (req, res) => {
  if (!adminKeypair) {
    return res.status(503).json({ error: "Sponsor wallet belum dikonfigurasi di server" });
  }

  const { recipient, amount, assetType, objectId } = req.body;
  const senderAddress = req.user.suiAddress;

  if (!senderAddress || !isValidSuiAddr(senderAddress)) {
    return res.status(400).json({ error: "Wallet address required" });
  }
  if (!isValidSuiAddr(recipient)) {
    return res.status(400).json({ error: "Alamat penerima tidak valid" });
  }
  if (!['sui', 'token', 'nft'].includes(assetType)) {
    return res.status(400).json({ error: "Jenis aset tidak valid" });
  }
  if (assetType !== 'sui' && (!objectId || typeof objectId !== 'string' || !/^0x[a-fA-F0-9]{64}(::[a-zA-Z0-9_]+::[a-zA-Z0-9_]+)?$/.test(objectId.trim()))) {
    return res.status(400).json({ error: "Object ID atau Coin Type tidak valid" });
  }

  let amountInMist = 0n;
  if (assetType === 'sui' || assetType === 'token') {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0 || num > 1_000_000_000) {
      return res.status(400).json({ error: "Jumlah aset harus lebih dari 0" });
    }
    amountInMist = BigInt(Math.floor(num * 1_000_000_000));
    if (amountInMist <= 0n) {
      return res.status(400).json({ error: "Jumlah aset terlalu kecil" });
    }
  }

  try {
    const tx = new Transaction();
    tx.setSender(senderAddress);
    tx.setGasOwner(adminKeypair.toSuiAddress());
    tx.setGasBudget(10000000);

    if (assetType === 'sui') {
      const coinsRes = await suiClient.listCoins({ owner: senderAddress });
      const userCoins = coinsRes.objects || [];

      const suitableCoin = userCoins.find(c => BigInt(c.balance) >= amountInMist);
      if (suitableCoin) {
        const [coin] = tx.splitCoins(tx.object(suitableCoin.objectId), [tx.pure.u64(amountInMist)]);
        tx.transferObjects([coin], tx.pure.address(recipient));
      } else {
        if (userCoins.length === 0) {
          return res.status(400).json({ error: "error_insufficient_sui" });
        }
        const totalBalance = userCoins.reduce((sum, c) => sum + BigInt(c.balance), 0n);
        if (totalBalance < amountInMist) {
          return res.status(400).json({ error: "error_insufficient_coin" });
        }
        const primaryCoin = tx.object(userCoins[0].objectId);
        if (userCoins.length > 1) {
          tx.mergeCoins(primaryCoin, userCoins.slice(1).map(c => tx.object(c.objectId)));
        }
        const [coin] = tx.splitCoins(primaryCoin, [tx.pure.u64(amountInMist)]);
        tx.transferObjects([coin], tx.pure.address(recipient));
      }
    } else if (assetType === 'token') {
      const cleanObjectId = objectId.trim();
      if (cleanObjectId.includes('::')) {
        const tokenCoinsRes = await suiClient.listCoins({ owner: senderAddress, coinType: cleanObjectId });
        const tokenCoins = tokenCoinsRes.objects || [];
        if (tokenCoins.length === 0) {
          return res.status(400).json({ error: "error_insufficient_coin" });
        }
        const totalTokenBalance = tokenCoins.reduce((sum, c) => sum + BigInt(c.balance), 0n);
        if (totalTokenBalance < amountInMist) {
          return res.status(400).json({ error: "error_insufficient_coin" });
        }
        const primaryTokenCoin = tx.object(tokenCoins[0].objectId);
        if (tokenCoins.length > 1) {
          tx.mergeCoins(primaryTokenCoin, tokenCoins.slice(1).map(c => tx.object(c.objectId)));
        }
        const [coin] = tx.splitCoins(primaryTokenCoin, [tx.pure.u64(amountInMist)]);
        tx.transferObjects([coin], tx.pure.address(recipient));
      } else {
        const [coin] = tx.splitCoins(tx.object(cleanObjectId), [tx.pure.u64(amountInMist)]);
        tx.transferObjects([coin], tx.pure.address(recipient));
      }
    } else if (assetType === 'nft') {
      tx.transferObjects([tx.object(objectId.trim())], tx.pure.address(recipient));
    }

    const buildRes = await tx.build({ client: suiClient });
    const signed = await adminKeypair.signTransaction(buildRes);
    const sponsorSignature = signed.signature;

    res.json({ sponsoredTxBytes: Buffer.from(buildRes).toString('base64'), sponsorSignature });
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/sponsor:', 'Gagal membangun transaksi sponsor');
  }
});

app.post('/api/tx/record', authenticateJWT, writeLimiter, async (req, res) => {
  const { digest, assetType, amount, recipient } = req.body;
  const senderAddress = req.user.suiAddress;
  if (!senderAddress || !isValidSuiAddr(senderAddress)) {
    return res.status(400).json({ error: 'Wallet pengirim belum terhubung' });
  }
  if (!isValidTxDigest(digest) || !isValidSuiAddr(recipient)) {
    return res.status(400).json({ error: 'Digest transaksi atau alamat penerima tidak valid' });
  }

  try {
    // Verify on-chain that this digest exists, succeeded, and was sent by the authenticated user's Sui wallet
    let txRes;
    try {
      txRes = await suiClient.getTransaction({ digest, include: { transaction: true } });
    } catch (_) {
      await new Promise((r) => setTimeout(r, 600));
      txRes = await suiClient.getTransaction({ digest, include: { transaction: true } });
    }

    if (
      !txRes ||
      txRes.$kind !== 'Transaction' ||
      !txRes.Transaction?.status?.success ||
      txRes.Transaction.transaction?.sender?.toLowerCase() !== senderAddress.toLowerCase()
    ) {
      return res.status(400).json({ error: 'Transaksi tidak ditemukan atau tidak valid untuk akun ini' });
    }

    const cleanAssetType = ['sui', 'token', 'nft'].includes(assetType) ? assetType : 'asset';
    const cleanAmount = amount !== undefined && amount !== null ? sanitizeText(String(amount), 32) : '';

    await logActivity(req.user.id, "tx_send", {
      assetType: cleanAssetType,
      amount: cleanAmount,
      recipient,
      digest
    });

    const receiver = await prisma.user.findUnique({ where: { suiAddress: recipient.toLowerCase() } });
    if (receiver && receiver.id !== req.user.id) {
      await logActivity(receiver.id, "tx_receive", {
        assetType: cleanAssetType,
        amount: cleanAmount,
        sender: senderAddress,
        digest
      });
    }

    res.json({ success: true });
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/tx/record:');
  }
});

app.post('/api/lokasi/:id/claim', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const lokasiId = parsePositiveInt(req.params.id);
    if (!lokasiId) return res.status(400).json({ error: 'ID lokasi tidak valid' });

    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!lokasi) return res.status(404).json({ error: 'Lokasi tidak ditemukan' });

    const existingClaim = await prisma.claimRequest.findFirst({
      where: { userId: req.user.id, lokasiId, status: 'pending' }
    });
    if (existingClaim) {
      return res.status(409).json({ error: 'Anda sudah memiliki permintaan klaim yang sedang diproses' });
    }

    const claim = await prisma.claimRequest.create({ data: { userId: req.user.id, lokasiId } });
    await logActivity(req.user.id, "claim_request", { location: lokasi.nama });
    res.json(claim);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/lokasi/:id/claim:');
  }
});

app.get('/api/admin/claims', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const claims = await prisma.claimRequest.findMany({
      where: { status: 'pending' },
      include: {
        user: { select: { id: true, nama: true, suiAddress: true } },
        lokasi: true
      }
    });
    res.json(claims);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/admin/claims:');
  }
});

app.patch('/api/admin/claims/:id', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const claimId = parsePositiveInt(req.params.id);
    if (!claimId) return res.status(400).json({ error: 'ID klaim tidak valid' });
    if (!['approved', 'rejected'].includes(req.body.status)) {
      return res.status(400).json({ error: 'Status klaim tidak valid' });
    }

    const claim = await prisma.claimRequest.update({
      where: { id: claimId },
      data: { status: req.body.status },
      include: { lokasi: true }
    });
    if (req.body.status === 'approved') {
      await prisma.lokasiWisata.update({ where: { id: claim.lokasiId }, data: { ownerId: claim.userId } });
      await logActivity(claim.userId, "claim_approved", { name: claim.lokasi.nama });
    }
    res.json(claim);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/admin/claims/:id:');
  }
});

// ==========================================
// ENDPOINTS: MASTER OPD & ADUAN MASYARAKAT
// ==========================================
const ADUAN_CATEGORIES = [
  "Layanan Publik",
  "Sarana/Prasarana Umum",
  "Kebersihan/Lingkungan",
  "Kejadian"
];

const DEFAULT_OPD_LIST = [
  "Dinas PUPR",
  "DLHK (Kebersihan & Lingkungan)",
  "Dinas Perhubungan",
  "Satpol PP & Damkar",
  "BPBD",
  "Dinas Pariwisata & Kebudayaan",
  "Dinas Kesehatan",
  "Dinas Kominfo & Persandian",
  "Pemerintah Kecamatan/Kelurahan/Desa"
];

async function ensureInitialOpdSeeded() {
  try {
    const count = await prisma.opd.count();
    if (count === 0) {
      const opdLogCount = await prisma.activityLog.count({
        where: { type: { in: ['opd_add', 'opd_update', 'opd_delete'] } }
      });
      if (opdLogCount === 0) {
        await prisma.opd.createMany({
          data: DEFAULT_OPD_LIST.map((nama) => ({ nama })),
          skipDuplicates: true
        });
      }
    }
  } catch (err) {
    console.error('[OPD] Seed warning:', err.message);
  }
}

async function ensureOpdSaved(rawInstansi) {
  const clean = sanitizeText(rawInstansi, 120);
  if (!clean) return null;
  const existing = await prisma.opd.findFirst({
    where: { nama: { equals: clean, mode: 'insensitive' } }
  });
  if (existing) return existing.nama;
  try {
    const created = await prisma.opd.create({ data: { nama: clean } });
    return created.nama;
  } catch (_) {
    const retry = await prisma.opd.findFirst({
      where: { nama: { equals: clean, mode: 'insensitive' } }
    });
    return retry ? retry.nama : clean;
  }
}

function serializeAduan(aduan, viewerUser) {
  const isMine = Boolean(viewerUser && aduan.userId === viewerUser.id);
  const pelaporNama = aduan.isAnonymous
    ? 'Pelapor Anonim'
    : maskDisplayName(aduan.user?.nama, 'Warga Sinjai');

  return {
    id: aduan.id,
    ticketCode: `ADU-${String(aduan.id).padStart(4, '0')}`,
    kategori: aduan.kategori,
    isi: redactPII(aduan.isi),
    foto: sanitizeMediaUrl(aduan.foto),
    status: aduan.status,
    isAnonymous: Boolean(aduan.isAnonymous),
    latitude: typeof aduan.latitude === 'number' && Number.isFinite(aduan.latitude) ? aduan.latitude : null,
    longitude: typeof aduan.longitude === 'number' && Number.isFinite(aduan.longitude) ? aduan.longitude : null,
    lokasiSumber: aduan.lokasiSumber || null,
    instansi: aduan.instansi || null,
    tanggapan: aduan.tanggapan ? redactPII(aduan.tanggapan) : null,
    fotoTindakLanjut: sanitizeMediaUrl(aduan.fotoTindakLanjut),
    diprosesAt: aduan.diprosesAt,
    selesaiAt: aduan.selesaiAt,
    createdAt: aduan.createdAt,
    updatedAt: aduan.updatedAt,
    isMine,
    pelapor: { nama: pelaporNama },
    comments: (aduan.comments || []).map((c) => ({
      id: c.id,
      aduanId: c.aduanId,
      text: redactPII(c.text),
      createdAt: c.createdAt,
      user: { nama: maskDisplayName(c.user?.nama, 'Warga') }
    }))
  };
}

app.get('/api/opd', async (req, res) => {
  try {
    await ensureInitialOpdSeeded();
    const list = await prisma.opd.findMany({ orderBy: { nama: 'asc' } });
    res.json(list);
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/opd:');
  }
});

app.post('/api/opd', authenticateJWT, adminOnly, writeLimiter, async (req, res) => {
  try {
    const nameCheck = validateServerContent(req.body.nama, 120, false);
    if (!nameCheck.valid) {
      return res.status(400).json({ error: nameCheck.error });
    }
    const cleanNama = nameCheck.clean;
    const dup = await prisma.opd.findFirst({
      where: { nama: { equals: cleanNama, mode: 'insensitive' } }
    });
    if (dup) {
      return res.status(409).json({ error: "Nama OPD sudah ada dalam daftar" });
    }

    const created = await prisma.opd.create({ data: { nama: cleanNama } });
    await logActivity(req.user.id, "opd_add", {
      id: created.id,
      nama: created.nama,
      adminName: req.user.nama || "Admin"
    });
    res.status(201).json(created);
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/opd:');
  }
});

app.patch('/api/opd/:id', authenticateJWT, adminOnly, writeLimiter, async (req, res) => {
  try {
    const opdId = parsePositiveInt(req.params.id);
    if (!opdId) return res.status(400).json({ error: "ID OPD tidak valid" });

    const nameCheck = validateServerContent(req.body.nama, 120, false);
    if (!nameCheck.valid) {
      return res.status(400).json({ error: nameCheck.error });
    }
    const cleanNama = nameCheck.clean;

    const existing = await prisma.opd.findUnique({ where: { id: opdId } });
    if (!existing) return res.status(404).json({ error: "OPD tidak ditemukan" });

    const dup = await prisma.opd.findFirst({
      where: {
        nama: { equals: cleanNama, mode: 'insensitive' },
        NOT: { id: opdId }
      }
    });
    if (dup) {
      return res.status(409).json({ error: "Nama OPD tersebut sudah digunakan" });
    }

    const [updated] = await prisma.$transaction([
      prisma.opd.update({ where: { id: opdId }, data: { nama: cleanNama } }),
      prisma.aduan.updateMany({ where: { instansi: existing.nama }, data: { instansi: cleanNama } })
    ]);

    await logActivity(req.user.id, "opd_update", {
      id: opdId,
      oldNama: existing.nama,
      newNama: cleanNama,
      adminName: req.user.nama || "Admin"
    });
    res.json(updated);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/opd/:id:');
  }
});

app.delete('/api/opd/:id', authenticateJWT, adminOnly, writeLimiter, async (req, res) => {
  try {
    const opdId = parsePositiveInt(req.params.id);
    if (!opdId) return res.status(400).json({ error: "ID OPD tidak valid" });

    const existing = await prisma.opd.findUnique({ where: { id: opdId } });
    if (!existing) return res.status(404).json({ error: "OPD tidak ditemukan" });

    await prisma.opd.delete({ where: { id: opdId } });
    await logActivity(req.user.id, "opd_delete", {
      id: opdId,
      nama: existing.nama,
      adminName: req.user.nama || "Admin"
    });
    res.json({ success: true });
  } catch (err) {
    return safeServerError(res, err, '[API] DELETE /api/opd/:id:');
  }
});

// Letakkan /api/aduan/rekap sebelum /api/aduan/:id/...
app.get('/api/aduan/rekap', async (req, res) => {
  try {
    const { year, month } = req.query;
    const where = { isHidden: false };

    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))) {
      const [yStr, mStr] = String(month).split('-');
      const y = Number.parseInt(yStr, 10);
      const m = Number.parseInt(mStr, 10);
      const start = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
      const end = new Date(Date.UTC(y, m, 1, 0, 0, 0));
      where.createdAt = { gte: start, lt: end };
    } else if (year && /^\d{4}$/.test(String(year))) {
      const y = Number.parseInt(String(year), 10);
      const start = new Date(Date.UTC(y, 0, 1, 0, 0, 0));
      const end = new Date(Date.UTC(y + 1, 0, 1, 0, 0, 0));
      where.createdAt = { gte: start, lt: end };
    }

    const rows = await prisma.aduan.findMany({
      where,
      select: {
        status: true,
        kategori: true,
        instansi: true,
        createdAt: true,
        diprosesAt: true,
        selesaiAt: true
      }
    });

    const summary = {
      total: rows.length,
      baru: 0,
      diproses: 0,
      selesai: 0,
      completionRate: 0,
      avgResolutionHours: null
    };

    const kategoriMap = new Map();
    for (const cat of ADUAN_CATEGORIES) {
      kategoriMap.set(cat, { kategori: cat, baru: 0, diproses: 0, selesai: 0, total: 0, completionRate: 0 });
    }

    const instansiMap = new Map();
    const monthMap = new Map();
    let totalDurationHours = 0;
    let resolvedWithDuration = 0;

    for (const r of rows) {
      const st = ['baru', 'diproses', 'selesai'].includes(r.status) ? r.status : 'baru';
      summary[st] += 1;

      if (st === 'selesai' && r.selesaiAt && r.createdAt) {
        const hrs = Math.max(0, (new Date(r.selesaiAt).getTime() - new Date(r.createdAt).getTime()) / 3600000);
        totalDurationHours += hrs;
        resolvedWithDuration += 1;
      }

      if (!kategoriMap.has(r.kategori)) {
        kategoriMap.set(r.kategori, { kategori: r.kategori, baru: 0, diproses: 0, selesai: 0, total: 0, completionRate: 0 });
      }
      const kEntry = kategoriMap.get(r.kategori);
      kEntry[st] += 1;
      kEntry.total += 1;

      const isUnassigned = !r.instansi || !r.instansi.trim();
      const opdKey = isUnassigned ? 'Belum Didisposisi' : r.instansi.trim();
      if (!instansiMap.has(opdKey)) {
        instansiMap.set(opdKey, {
          instansi: opdKey,
          isUnassigned,
          baru: 0,
          diproses: 0,
          selesai: 0,
          total: 0,
          completionRate: 0,
          avgResolutionHours: null,
          _durationSum: 0,
          _durationCount: 0
        });
      }
      const iEntry = instansiMap.get(opdKey);
      iEntry[st] += 1;
      iEntry.total += 1;
      if (st === 'selesai' && r.selesaiAt && r.createdAt) {
        iEntry._durationSum += Math.max(0, (new Date(r.selesaiAt).getTime() - new Date(r.createdAt).getTime()) / 3600000);
        iEntry._durationCount += 1;
      }

      const d = new Date(r.createdAt);
      const mKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      if (!monthMap.has(mKey)) {
        monthMap.set(mKey, { month: mKey, baru: 0, diproses: 0, selesai: 0, total: 0 });
      }
      const mEntry = monthMap.get(mKey);
      mEntry[st] += 1;
      mEntry.total += 1;
    }

    summary.completionRate = summary.total > 0 ? Math.round((summary.selesai / summary.total) * 100) : 0;
    summary.avgResolutionHours = resolvedWithDuration > 0
      ? Number((totalDurationHours / resolvedWithDuration).toFixed(1))
      : null;

    const byKategori = Array.from(kategoriMap.values()).map((k) => ({
      ...k,
      completionRate: k.total > 0 ? Math.round((k.selesai / k.total) * 100) : 0
    }));

    const byInstansi = Array.from(instansiMap.values())
      .map(({ _durationSum, _durationCount, ...rest }) => ({
        ...rest,
        completionRate: rest.total > 0 ? Math.round((rest.selesai / rest.total) * 100) : 0,
        avgResolutionHours: _durationCount > 0 ? Number((_durationSum / _durationCount).toFixed(1)) : null
      }))
      .sort((a, b) => {
        if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
        return b.total - a.total;
      });

    const monthlyTrend = Array.from(monthMap.values())
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(-6);

    res.json({ summary, byKategori, byInstansi, monthlyTrend });
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/aduan/rekap:');
  }
});

app.get('/api/aduan', optionalAuthenticateJWT, async (req, res) => {
  try {
    const { kategori, status, instansi, mine } = req.query;
    const where = { isHidden: false };

    if (mine === 'true') {
      if (!req.user) {
        return res.json([]);
      }
      where.userId = req.user.id;
    }

    if (kategori && kategori !== 'Semua') {
      const cat = sanitizeText(kategori, 80);
      if (!ADUAN_CATEGORIES.includes(cat)) {
        return res.status(400).json({ error: "Kategori aduan tidak valid" });
      }
      where.kategori = cat;
    }

    if (status && status !== 'Semua') {
      const st = sanitizeText(status, 30);
      if (!['baru', 'diproses', 'selesai'].includes(st)) {
        return res.status(400).json({ error: "Status aduan tidak valid" });
      }
      where.status = st;
    }

    if (instansi && instansi !== 'Semua') {
      if (instansi === '__BELUM__') {
        where.OR = [{ instansi: null }, { instansi: '' }];
      } else {
        where.instansi = sanitizeText(instansi, 120);
      }
    }

    const aduanList = await prisma.aduan.findMany({
      where,
      take: 200,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { nama: true } },
        comments: {
          where: { isHidden: false },
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { nama: true } } }
        }
      }
    });
    res.json(aduanList.map((item) => serializeAduan(item, req.user)));
  } catch (err) {
    return safeServerError(res, err, '[API] GET /api/aduan:');
  }
});

app.post('/api/aduan', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const { kategori, isi, foto, isAnonymous, latitude, longitude, lokasiSumber } = req.body;
    const isiCheck = validateServerContent(isi, 2000, false);
    if (!isiCheck.valid) {
      return res.status(400).json({ error: isiCheck.error });
    }
    if (!kategori || !ADUAN_CATEGORIES.includes(kategori)) {
      return res.status(400).json({ error: "Kategori aduan tidak valid" });
    }
    const isiSafe = redactPII(isiCheck.clean);
    const fotoClean = sanitizeMediaUrl(foto);

    let validLat = null;
    let validLng = null;
    let validSumber = null;
    if (
      latitude !== undefined &&
      latitude !== null &&
      latitude !== '' &&
      longitude !== undefined &&
      longitude !== null &&
      longitude !== ''
    ) {
      const parsedLat = Number(latitude);
      const parsedLng = Number(longitude);
      if (
        Number.isFinite(parsedLat) &&
        Number.isFinite(parsedLng) &&
        parsedLat >= -90 &&
        parsedLat <= 90 &&
        parsedLng >= -180 &&
        parsedLng <= 180 &&
        !(parsedLat === 0 && parsedLng === 0)
      ) {
        validLat = Number(parsedLat.toFixed(6));
        validLng = Number(parsedLng.toFixed(6));
        validSumber = ['foto', 'kamera', 'gps'].includes(lokasiSumber) ? lokasiSumber : 'gps';
      }
    }

    const aduan = await prisma.aduan.create({
      data: {
        userId: req.user.id,
        kategori,
        isi: isiSafe,
        foto: fotoClean,
        isAnonymous: Boolean(isAnonymous),
        latitude: validLat,
        longitude: validLng,
        lokasiSumber: validSumber
      },
      include: {
        user: { select: { nama: true } },
        comments: { include: { user: { select: { nama: true } } } }
      }
    });

    await logActivity(req.user.id, "add_aduan", {
      id: aduan.id,
      kategori,
      isAnonymous: Boolean(isAnonymous),
      isi: isiSafe.slice(0, 60)
    });

    res.status(201).json(serializeAduan(aduan, req.user));
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/aduan:');
  }
});

app.post('/api/aduan/:id/comment', authenticateJWT, writeLimiter, async (req, res) => {
  try {
    const aduanId = parsePositiveInt(req.params.id);
    if (!aduanId) {
      return res.status(400).json({ error: "ID aduan tidak valid" });
    }
    const textCheck = validateServerContent(req.body.text, 1000, false);
    if (!textCheck.valid) {
      return res.status(400).json({ error: textCheck.error });
    }
    const textSafe = redactPII(textCheck.clean);

    const target = await prisma.aduan.findUnique({ where: { id: aduanId } });
    if (!target || target.isHidden) {
      return res.status(404).json({ error: "Aduan tidak ditemukan" });
    }

    const comment = await prisma.aduanComment.create({
      data: {
        aduanId,
        userId: req.user.id,
        text: textSafe
      },
      include: { user: { select: { nama: true } } }
    });

    await logActivity(req.user.id, "aduan_comment", { aduanId });
    res.status(201).json({
      id: comment.id,
      aduanId: comment.aduanId,
      text: comment.text,
      createdAt: comment.createdAt,
      user: { nama: maskDisplayName(comment.user?.nama, 'Warga') }
    });
  } catch (err) {
    return safeServerError(res, err, '[API] POST /api/aduan/:id/comment:');
  }
});

app.patch('/api/aduan/:id/status', authenticateJWT, adminOnly, writeLimiter, async (req, res) => {
  try {
    const aduanId = parsePositiveInt(req.params.id);
    if (!aduanId) return res.status(400).json({ error: "ID aduan tidak valid" });
    const { status, instansi, tanggapan, fotoTindakLanjut } = req.body;
    if (!['baru', 'diproses', 'selesai'].includes(status)) {
      return res.status(400).json({ error: "Status aduan tidak valid" });
    }

    const existing = await prisma.aduan.findUnique({ where: { id: aduanId } });
    if (!existing) return res.status(404).json({ error: "Aduan tidak ditemukan" });

    const updateData = { status };

    if (instansi !== undefined) {
      if (instansi === null || String(instansi).trim() === '') {
        updateData.instansi = null;
      } else {
        const instansiCheck = validateServerContent(String(instansi), 120, false);
        if (!instansiCheck.valid) {
          return res.status(400).json({ error: instansiCheck.error });
        }
        updateData.instansi = await ensureOpdSaved(instansiCheck.clean);
      }
    }

    if (tanggapan !== undefined) {
      if (tanggapan === null || String(tanggapan).trim() === '') {
        updateData.tanggapan = null;
      } else {
        const tanggapanCheck = validateServerContent(String(tanggapan), 2000, true);
        if (!tanggapanCheck.valid) {
          return res.status(400).json({ error: tanggapanCheck.error });
        }
        updateData.tanggapan = redactPII(tanggapanCheck.clean);
      }
    }

    if (fotoTindakLanjut !== undefined) {
      if (fotoTindakLanjut === null || String(fotoTindakLanjut).trim() === '') {
        updateData.fotoTindakLanjut = null;
      } else {
        const cleanFoto = sanitizeMediaUrl(fotoTindakLanjut);
        if (!cleanFoto) {
          return res.status(400).json({ error: "URL foto tindak lanjut tidak valid" });
        }
        updateData.fotoTindakLanjut = cleanFoto;
      }
    }

    const now = new Date();
    if (status === 'baru') {
      updateData.diprosesAt = null;
      updateData.selesaiAt = null;
    } else if (status === 'diproses') {
      updateData.diprosesAt = existing.diprosesAt || now;
      updateData.selesaiAt = null;
    } else if (status === 'selesai') {
      updateData.diprosesAt = existing.diprosesAt || now;
      updateData.selesaiAt = existing.status === 'selesai' && existing.selesaiAt ? existing.selesaiAt : now;
    }

    const updated = await prisma.aduan.update({
      where: { id: aduanId },
      data: updateData,
      include: {
        user: { select: { nama: true } },
        comments: {
          where: { isHidden: false },
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { nama: true } } }
        }
      }
    });

    await logActivity(req.user.id, "aduan_status", {
      id: aduanId,
      status,
      instansi: updated.instansi || null,
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(serializeAduan(updated, req.user));
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/aduan/:id/status:');
  }
});

app.patch('/api/aduan/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const aduanId = parsePositiveInt(req.params.id);
    if (!aduanId) return res.status(400).json({ error: "ID aduan tidak valid" });
    const updated = await prisma.aduan.update({
      where: { id: aduanId },
      data: { isHidden: Boolean(req.body.isHidden) }
    });

    await logActivity(req.user.id, "moderation_aduan", {
      id: aduanId,
      isHidden: Boolean(req.body.isHidden),
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/aduan/:id/hide:');
  }
});

app.patch('/api/aduan/comment/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const commentId = parsePositiveInt(req.params.id);
    if (!commentId) return res.status(400).json({ error: "ID komentar aduan tidak valid" });
    const updated = await prisma.aduanComment.update({
      where: { id: commentId },
      data: { isHidden: Boolean(req.body.isHidden) }
    });

    await logActivity(req.user.id, "moderation_aduan_comment", {
      id: commentId,
      isHidden: Boolean(req.body.isHidden),
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) {
    return safeServerError(res, err, '[API] PATCH /api/aduan/comment/:id/hide:');
  }
});

app.listen(PORT, () => console.log(`Backend running on port ${PORT}`));
