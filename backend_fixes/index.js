require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const { Pool } = require('pg');
const { PrismaPg } = require('@prisma/adapter-pg');
const multer = require('multer');
const path = require('path');
const jwt = require('jsonwebtoken');
const jwksClient = require('jwks-rsa');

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

app.use(cors({ origin: '*', methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] }));
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ==========================================
// AUTH & ADMIN UTILS (WEB3AUTH READY)
// ==========================================
const ADMIN_GOOGLE_SUBS = [
  "kilas.kareba@gmail.com", 
  "108894884918420715569",
  "muhammad.takdir@gmail.com"
];

const w3aClient = jwksClient({
  jwksUri: 'https://api-auth.web3auth.io/jwks',
  cache: true,
  rateLimit: true,
  jwksRequestsPerMinute: 5
});

function getKey(header, callback){
  w3aClient.getSigningKey(header.kid, function(err, key) {
    if (err) return callback(err);
    const signingKey = key.publicKey || key.rsaPublicKey;
    callback(null, signingKey);
  });
}

const authenticateJWT = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    // If it's a GET request to a user-specific endpoint, we might allow it without auth if address matches
    // But for now, let's log and proceed if we want to support optional auth
    return res.status(401).json({ error: "Token diperlukan" });
  }

  const token = authHeader.split(' ')[1];
  if (!token || token === "undefined" || token === "null") {
    return res.status(401).json({ error: "Token tidak valid atau kosong" });
  }
  
  jwt.verify(token, getKey, async (err, decoded) => {
    if (err) {
      console.error("[AUTH] JWT Verification Error:", err.message);
      return res.status(403).json({ error: "Token tidak valid: " + err.message });
    }
    
    // User identifier from Web3Auth (can be sub or email or verifierId)
    // Priority: sub (usually numeric or stable ID) > verifierId > email
    const sub = decoded.sub || decoded.verifierId || decoded.email;

    // Masked log for security
    console.log(`[AUTH] Valid token for: ${decoded.email || sub}`);

    try {
      req.googleUser = {
        sub: sub,
        email: decoded.email,
        name: decoded.name || decoded.nickname || "Traveler"
      };

      // Find user by current sub
      let user = await prisma.user.findUnique({ where: { googleSub: sub } });

      // MIGRATION LOGIC: If not found by sub, try finding by email in googleSub (for older records)
      if (!user && decoded.email) {
        user = await prisma.user.findFirst({ 
          where: { OR: [{ googleSub: decoded.email }, { nama: req.googleUser.name }] } 
        });
        
        if (user) {
          console.log(`[MIGRATION] Linking user ${user.id} from old ID/Email to new sub: ${sub}`);
          user = await prisma.user.update({
            where: { id: user.id },
            data: { googleSub: sub }
          });
        }
      }

      // If still not found, create new
      if (!user) {
        user = await prisma.user.create({
          data: {
            googleSub: sub,
            nama: req.googleUser.name,
            suiAddress: null
          }
        });
      }

      req.user = user;
      console.log(`[AUTH] Authenticated user: ${sub}, ID: ${req.user.id}`);
      next();
    } catch (dbErr) {
      console.error("[AUTH] User Sync Error:", dbErr);
      res.status(500).json({ error: "User sync failed" });
    }
  });
};

const adminOnly = (req, res, next) => {
  if (!req.googleUser || !ADMIN_GOOGLE_SUBS.includes(req.googleUser.sub)) {
    // Also check email as fallback for admin
    if (req.googleUser && ADMIN_GOOGLE_SUBS.includes(req.googleUser.email)) {
      return next();
    }
    return res.status(403).json({ error: "Akses khusus admin" });
  }
  next();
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

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + path.extname(file.originalname).toLowerCase());
  }
});
const upload = multer({ storage: storage });

app.post('/api/upload', upload.single('foto'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });
  res.json({ url: `/uploads/${req.file.filename}` });
});

app.get('/api/lokasi', async (req, res) => {
  try {
    const { page, limit, category, search, all } = req.query;
    
    // Build filter clause
    const where = {};
    if (all !== 'true') {
      where.isVerified = true;
    }
    
    if (category) {
      where.kategori = category;
    }
    if (search) {
      where.OR = [
        { nama: { contains: search, mode: 'insensitive' } },
        { deskripsi: { contains: search, mode: 'insensitive' } }
      ];
    }

    // Handle Pagination
    if (page && limit) {
      const p = parseInt(page);
      const l = parseInt(limit);
      const skip = (p - 1) * l;
      
      const lokasi = await prisma.lokasiWisata.findMany({
        where,
        skip: skip,
        take: l,
        orderBy: { createdAt: 'desc' }
      });
      return res.json(lokasi);
    }

    // Default: Fetch all (for Map view)
    const lokasi = await prisma.lokasiWisata.findMany({ 
      where,
      orderBy: { createdAt: 'desc' } 
    });
    res.json(lokasi);
  } catch (err) { 
    res.status(500).json({ error: err.message }); 
  }
});

app.get('/api/lokasi/:id', async (req, res) => {
  try {
    const lokasi = await prisma.lokasiWisata.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        _count: { select: { likes: true, comments: true, checkIns: true } },
        owner: { select: { nama: true, suiAddress: true } },
        likes: { include: { user: { select: { suiAddress: true } } } },
        comments: { 
          where: { parentId: null, isHidden: false }, 
          orderBy: { waktu: 'desc' },
          include: { user: { select: { nama: true } }, replies: { where: { isHidden: false }, include: { user: { select: { nama: true } } } } }
        },
        checkIns: {
          where: { isHidden: false }, orderBy: { waktu: 'desc' }, take: 10,
          include: { user: { select: { nama: true, suiAddress: true } }, likes: { include: { user: { select: { suiAddress: true } } } }, _count: { select: { likes: true } } }
        }
      }
    });
    res.json(lokasi);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/lokasi', authenticateJWT, async (req, res) => {
  try {
    const isAdmin = ADMIN_GOOGLE_SUBS.includes(req.googleUser.sub);
    const lat = parseFloat(req.body.latitude);
    const lng = parseFloat(req.body.longitude);
    
    const lokasi = await prisma.lokasiWisata.create({
      data: { 
        nama: req.body.nama, kategori: req.body.kategori, deskripsi: req.body.deskripsi,
        latitude: isNaN(lat) ? 0 : lat, 
        longitude: isNaN(lng) ? 0 : lng,
        fotoUtama: req.body.foto || req.body.fotoUtama, 
        galeri: req.body.galeri || [],
        suiAddress: req.body.suiAddress, isVerified: isAdmin 
      }
    });
    await logActivity(req.user.id, "add_location", { name: lokasi.nama, status: isAdmin ? "auto-verified" : "pending" });
    res.json(lokasi);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/lokasi/:id', authenticateJWT, async (req, res) => {
  try {
    const lokasiId = parseInt(req.params.id);
    const isAdmin = ADMIN_GOOGLE_SUBS.includes(req.googleUser.sub);
    const existing = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!existing) return res.status(404).json({ error: "Not found" });

    if (!isAdmin && existing.ownerId !== req.user.id) return res.status(403).json({ error: "Denied" });

    // Validasi koordinat untuk ADMIN yang mencoba menyetujui (status 1/approved)
    if (isAdmin && req.body.status === 1) {
      const lat = parseFloat(req.body.latitude || existing.latitude);
      const lng = parseFloat(req.body.longitude || existing.longitude);
      
      if (!lat || !lng || isNaN(lat) || isNaN(lng) || lat === 0 || lng === 0) {
        return res.status(400).json({ error: "Koordinat tidak valid. Admin harus memverifikasi koordinat (latitude & longitude) sebelum menyetujui lokasi agar muncul di peta." });
      }
    }

    const updated = await prisma.lokasiWisata.update({
      where: { id: lokasiId },
      data: {
        nama: req.body.nama, deskripsi: req.body.deskripsi, kategori: req.body.kategori,
        fotoUtama: req.body.foto || req.body.fotoUtama,
        galeri: req.body.galeri || existing.galeri,
        ...(isAdmin && { 
          isVerified: req.body.status === 1, 
          latitude: parseFloat(req.body.latitude || existing.latitude), 
          longitude: parseFloat(req.body.longitude || existing.longitude) 
        })
      }
    });

    // LOG ADMIN APPROVAL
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
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/lokasi/:id', authenticateJWT, async (req, res) => {
  try {
    const lokasiId = parseInt(req.params.id);
    const isAdmin = ADMIN_GOOGLE_SUBS.includes(req.googleUser.sub);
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
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/lokasi/:id/unclaim', authenticateJWT, async (req, res) => {
  try {
    const lokasiId = parseInt(req.params.id);
    const isAdmin = ADMIN_GOOGLE_SUBS.includes(req.googleUser.sub);
    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    if (!isAdmin && lokasi.ownerId !== req.user.id) return res.status(403).json({ error: "Denied" });

    await prisma.lokasiWisata.update({ where: { id: lokasiId }, data: { ownerId: null } });
    await logActivity(req.user.id, "unclaim_location", { name: lokasi.nama });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// ENDPOINTS: SOCIAL
// ==========================================

app.post('/api/lokasi/:id/like', authenticateJWT, async (req, res) => {
  try {
    const existing = await prisma.locationLike.findUnique({ where: { userId_lokasiId: { userId: req.user.id, lokasiId: parseInt(req.params.id) } } });
    if (existing) {
      await prisma.locationLike.delete({ where: { id: existing.id } });
      await logActivity(req.user.id, "unlike_location", { id: req.params.id });
      res.json({ liked: false });
    } else {
      await prisma.locationLike.create({ data: { userId: req.user.id, lokasiId: parseInt(req.params.id) } });
      await logActivity(req.user.id, "like_location", { id: req.params.id });
      res.json({ liked: true });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/lokasi/:id/comment', authenticateJWT, async (req, res) => {
  try {
    const comment = await prisma.comment.create({
      data: { userId: req.user.id, lokasiId: parseInt(req.params.id), text: req.body.text, parentId: req.body.parentId ? parseInt(req.body.parentId) : null },
      include: { user: { select: { nama: true } } }
    });
    await logActivity(req.user.id, "comment", { id: req.params.id });
    res.json(comment);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/checkin/:id/like', authenticateJWT, async (req, res) => {
  try {
    const checkInId = parseInt(req.params.id);
    const userId = req.user.id;
    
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
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/checkin', authenticateJWT, async (req, res) => {
  try {
    const lokasiId = parseInt(req.body.lokasiId);
    
    // SECURITY: Cooldown check (prevent spam)
    const lastCheckIn = await prisma.checkIn.findFirst({
      where: { userId: req.user.id, lokasiId: lokasiId },
      orderBy: { waktu: 'desc' }
    });
    
    if (lastCheckIn) {
      const diff = Date.now() - new Date(lastCheckIn.waktu).getTime();
      if (diff < 60 * 60 * 1000) { // 1 hour cooldown per location
        return res.status(429).json({ error: "Harap tunggu sebelum check-in lagi di lokasi ini." });
      }
    }

    const record = await prisma.checkIn.create({ data: { userId: req.user.id, lokasiId: lokasiId, fotoUser: req.body.fotoUser, komentar: req.body.komentar } });
    await prisma.user.update({ where: { id: req.user.id }, data: { totalCheckIn: { increment: 1 } } });
    
    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: lokasiId } });
    await logActivity(req.user.id, "checkin", { location: lokasi?.nama, comment: req.body.komentar });
    
    // PASSPORT STAMP: If user has passport, add a digital stamp
    if (req.user.passportObjectId && lokasi) {
      addStampToPassport(req.user.passportObjectId, lokasi.id, lokasi.nama).catch(e => console.error("[PASSPORT] Async stamp error:", e));
    }

    res.json(record);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/checkin/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const checkInId = parseInt(req.params.id);
    const updated = await prisma.checkIn.update({
      where: { id: checkInId },
      data: { isHidden: req.body.isHidden }
    });
    await logActivity(req.user.id, "moderation_checkin", { 
      id: checkInId, 
      isHidden: req.body.isHidden,
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/comment/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const commentId = parseInt(req.params.id);
    const updated = await prisma.comment.update({
      where: { id: commentId },
      data: { isHidden: req.body.isHidden }
    });
    await logActivity(req.user.id, "moderation_comment", { 
      id: commentId, 
      isHidden: req.body.isHidden,
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==========================================
// ENDPOINTS: USER & ACTIVITY
// ==========================================

app.post('/api/user', authenticateJWT, async (req, res) => {
  try {
    const newAddress = req.body.suiAddress;
    const currentAddress = req.user.suiAddress;
    
    // Update address if provided and different
    const user = await prisma.user.update({ 
      where: { id: req.user.id }, 
      data: { suiAddress: newAddress || currentAddress } 
    });

    // MINT PASSPORT: If user has address but no passport NFT ID in DB
    if (user.suiAddress && !user.passportObjectId) {
      // Mint in background or wait? Better wait for better UX on first login
      const passportId = await mintPassport(user.id, user.nama || "Traveler", user.suiAddress);
      if (passportId) user.passportObjectId = passportId;
    }

    // Log address change and SYNC LOKASI records if it happened
    if (newAddress && newAddress !== currentAddress) {
       await logActivity(user.id, "update_address", { 
         old: currentAddress, 
         new: newAddress,
         reason: "web3auth_migration"
       });

       // SYNC: Update old suiAddress in LokasiWisata to new one
       if (currentAddress) {
         const syncResult = await prisma.lokasiWisata.updateMany({
           where: { suiAddress: currentAddress },
           data: { suiAddress: newAddress }
         });
         console.log(`[SYNC] Updated ${syncResult.count} locations from ${currentAddress} to ${newAddress}`);
       }
    }

    await logActivity(user.id, "login", { 
      name: user.nama, 
      email: req.googleUser.email, 
      suiAddress: user.suiAddress,
      provider: "web3auth"
    });
    res.json(user);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/user/:suiAddress/riwayat', async (req, res) => {
  try {
    const { suiAddress } = req.params;
    const authHeader = req.headers.authorization;
    let targetUserId = null;

    // OPTIONAL AUTH: If token is provided, try to identify user
    if (authHeader) {
      try {
        const token = authHeader.split(' ')[1];
        // Special case: "me" or matching address
        if (suiAddress === "me") {
          // We need full auth here, let's call the logic manually or just use the middleware logic
          // For simplicity, if suiAddress is NOT "me", we can proceed without strict auth
        }
      } catch (e) {}
    }

    // IF Address is provided, find user by address
    if (suiAddress !== "me") {
      const userByAddr = await prisma.user.findUnique({ where: { suiAddress } });
      if (userByAddr) targetUserId = userByAddr.id;
    }

    // If still no target but we have a token, we should have used authenticateJWT
    // Let's re-apply the middleware for the "me" case specifically or just let it be
    // RE-APPROACH: Restore the endpoint to its simplest form but keep the "me" support if we can.
    
    // BACKWARD COMPATIBLE: Search by suiAddress
    const data = await prisma.user.findUnique({
      where: { suiAddress: req.params.suiAddress },
      include: { checkIns: { include: { lokasi: true }, orderBy: { waktu: 'desc' } } }
    });
    
    if (data) return res.json(data);
    
    // FALLBACK for "me" or if not found by address: requires proper auth
    // To solve the 401, we MUST allow the GET request if it's by address
    res.json({ checkIns: [], totalCheckIn: 0 });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/user/:suiAddress/activity', authenticateJWT, async (req, res) => {
  try {
    const { date } = req.query;
    const { suiAddress } = req.params;
    
    console.log(`[API] Activity history request from sub: ${req.googleUser.sub}, userId: ${req.user.id}, targeting: ${suiAddress}`);

    // DEFAULT: Gunakan ID user yang sedang login (dari token)
    let targetUserId = req.user.id;

    // JIKA ADMIN: Boleh melihat user lain berdasarkan suiAddress di URL
    const isAdmin = ADMIN_GOOGLE_SUBS.includes(req.googleUser.sub);
    if (isAdmin && suiAddress && suiAddress !== req.user.suiAddress) {
      const otherUser = await prisma.user.findUnique({ where: { suiAddress } });
      if (otherUser) targetUserId = otherUser.id;
    }

    let whereClause = { userId: targetUserId };
    
    if (date) {
      const start = new Date(date);
      const end = new Date(date);
      end.setDate(end.getDate() + 1);
      whereClause.createdAt = { gte: start, lt: end };
    }

    const activities = await prisma.activityLog.findMany({ 
      where: whereClause, 
      orderBy: { createdAt: 'desc' }, 
      take: 500 
    });
    res.json(activities);
  } catch (err) { 
    console.error("[API] Error fetching activity:", err);
    res.status(500).json({ error: err.message }); 
  }
});

app.get('/api/admin/user-activity/:email', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const target = await prisma.user.findFirst({ where: { OR: [{ email: req.params.email }, { nama: req.params.email }, { googleSub: req.params.email }] } });
    if (!target) return res.status(404).json({ error: "Not found" });
    const activities = await prisma.activityLog.findMany({ where: { userId: target.id }, orderBy: { createdAt: 'desc' }, take: 500 });
    res.json({ user: target, activities });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/auth/logout', authenticateJWT, async (req, res) => {
  try {
    await logActivity(req.user.id, "logout");
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// OTHER ENDPOINTS (Sponsor, Leaderboard, Notifications, Claims)
app.get('/api/leaderboard', async (req, res) => {
  try {
    const users = await prisma.user.findMany({ include: { _count: { select: { checkIns: true, ownedLocations: true } } } });
    const leaderboard = users.map(u => ({ id: u.id, nama: u.nama, suiAddress: u.suiAddress, points: (u._count.checkIns * 1) + (u._count.ownedLocations * 5), totalCheckIn: u._count.checkIns, locationCount: u._count.ownedLocations })).sort((a,b) => b.points - a.points).slice(0,10);
    res.json(leaderboard);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/notifications', async (req, res) => {
  try {
    const data = await prisma.notification.findMany({ take: 10, orderBy: { createdAt: 'desc' } });
    res.json(data);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/notifications', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const notif = await prisma.notification.create({
      data: { 
        title: req.body.title, 
        message: req.body.message, 
        type: req.body.type || 'info' 
      }
    });
    res.json(notif);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/sponsor', authenticateJWT, async (req, res) => {
  if (!adminKeypair) {
    return res.status(503).json({ error: "Sponsor wallet belum dikonfigurasi di server" });
  }

  const { recipient, amount, assetType, objectId } = req.body;
  const senderAddress = req.user.suiAddress;
  
  if (!senderAddress) return res.status(400).json({ error: "Wallet address required" });

  try {
    const tx = new Transaction();
    tx.setSender(senderAddress);
    tx.setGasOwner(adminKeypair.toSuiAddress());
    tx.setGasBudget(10000000);

    if (assetType === 'sui') {
      const amountInMist = BigInt(Math.floor(parseFloat(amount) * 1_000_000_000));
      // Fetch user's SUI coins via Sui gRPC (listCoins defaults to 0x2::sui::SUI)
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
        // Merge user's own SUI coins first (never touching tx.gas which belongs to sponsor)
        const primaryCoin = tx.object(userCoins[0].objectId);
        if (userCoins.length > 1) {
          tx.mergeCoins(primaryCoin, userCoins.slice(1).map(c => tx.object(c.objectId)));
        }
        const [coin] = tx.splitCoins(primaryCoin, [tx.pure.u64(amountInMist)]);
        tx.transferObjects([coin], tx.pure.address(recipient));
      }
    } else if (assetType === 'token') {
      const amountInMist = BigInt(Math.floor(parseFloat(amount) * 1_000_000_000));
      if (typeof objectId === 'string' && objectId.includes('::')) {
        const tokenCoinsRes = await suiClient.listCoins({ owner: senderAddress, coinType: objectId });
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
        const [coin] = tx.splitCoins(tx.object(objectId), [tx.pure.u64(amountInMist)]);
        tx.transferObjects([coin], tx.pure.address(recipient));
      }
    } else if (assetType === 'nft') {
      tx.transferObjects([tx.object(objectId)], tx.pure.address(recipient));
    }

    const buildRes = await tx.build({ client: suiClient });
    const signed = await adminKeypair.signTransaction(buildRes);
    const sponsorSignature = signed.signature;

    res.json({ sponsoredTxBytes: Buffer.from(buildRes).toString('base64'), sponsorSignature });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/tx/record', authenticateJWT, async (req, res) => {
  const { digest, assetType, amount, recipient, senderAddress } = req.body;
  try {
    // 1. Record for Sender (Already in ActivityLog if via sponsor, but we update with digest)
    await logActivity(req.user.id, "tx_send", { assetType, amount, recipient, digest });
    
    // 2. Record for Receiver (Find receiver in DB if exists)
    const receiver = await prisma.user.findUnique({ where: { suiAddress: recipient } });
    if (receiver) {
      await logActivity(receiver.id, "tx_receive", { assetType, amount, sender: senderAddress, digest });
    }
    
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/lokasi/:id/claim', authenticateJWT, async (req, res) => {
  try {
    const claim = await prisma.claimRequest.create({ data: { userId: req.user.id, lokasiId: parseInt(req.params.id) } });
    const lokasi = await prisma.lokasiWisata.findUnique({ where: { id: parseInt(req.params.id) } });
    await logActivity(req.user.id, "claim_request", { location: lokasi?.nama });
    res.json(claim);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/admin/claims', authenticateJWT, adminOnly, async (req, res) => {
  const claims = await prisma.claimRequest.findMany({ where: { status: 'pending' }, include: { user: true, lokasi: true } });
  res.json(claims);
});

app.patch('/api/admin/claims/:id', authenticateJWT, adminOnly, async (req, res) => {
  const claim = await prisma.claimRequest.update({ where: { id: parseInt(req.params.id) }, data: { status: req.body.status }, include: { lokasi: true } });
  if (req.body.status === 'approved') {
    await prisma.lokasiWisata.update({ where: { id: claim.lokasiId }, data: { ownerId: claim.userId } });
    await logActivity(claim.userId, "claim_approved", { name: claim.lokasi.nama });
  }
  res.json(claim);
});

// ==========================================
// ENDPOINTS: ADUAN MASYARAKAT
// ==========================================
const ADUAN_CATEGORIES = [
  "Layanan Publik",
  "Sarana/Prasarana Umum",
  "Kebersihan/Lingkungan",
  "Kejadian"
];

app.get('/api/aduan', async (req, res) => {
  try {
    const { kategori } = req.query;
    const where = { isHidden: false };
    if (kategori && kategori !== 'Semua') {
      where.kategori = kategori;
    }

    const aduanList = await prisma.aduan.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, nama: true, suiAddress: true } },
        comments: {
          where: { isHidden: false },
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { id: true, nama: true } } }
        }
      }
    });
    res.json(aduanList);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/aduan', authenticateJWT, async (req, res) => {
  try {
    const { kategori, isi, foto } = req.body;
    if (!isi || !String(isi).trim()) {
      return res.status(400).json({ error: "Isi aduan wajib diisi" });
    }
    if (!kategori || !ADUAN_CATEGORIES.includes(kategori)) {
      return res.status(400).json({ error: "Kategori aduan tidak valid" });
    }

    const aduan = await prisma.aduan.create({
      data: {
        userId: req.user.id,
        kategori,
        isi: String(isi).trim(),
        foto: foto || null
      },
      include: {
        user: { select: { id: true, nama: true, suiAddress: true } },
        comments: { include: { user: { select: { id: true, nama: true } } } }
      }
    });

    await logActivity(req.user.id, "add_aduan", {
      id: aduan.id,
      kategori,
      isi: aduan.isi.slice(0, 80)
    });

    res.status(201).json(aduan);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/aduan/:id/comment', authenticateJWT, async (req, res) => {
  try {
    const aduanId = parseInt(req.params.id);
    const { text } = req.body;
    if (isNaN(aduanId)) {
      return res.status(400).json({ error: "ID aduan tidak valid" });
    }
    if (!text || !String(text).trim()) {
      return res.status(400).json({ error: "Komentar tidak boleh kosong" });
    }

    const target = await prisma.aduan.findUnique({ where: { id: aduanId } });
    if (!target || target.isHidden) {
      return res.status(404).json({ error: "Aduan tidak ditemukan" });
    }

    const comment = await prisma.aduanComment.create({
      data: {
        aduanId,
        userId: req.user.id,
        text: String(text).trim()
      },
      include: { user: { select: { id: true, nama: true } } }
    });

    await logActivity(req.user.id, "aduan_comment", { aduanId });
    res.status(201).json(comment);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/aduan/:id/status', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const aduanId = parseInt(req.params.id);
    const { status } = req.body;
    if (!['baru', 'diproses', 'selesai'].includes(status)) {
      return res.status(400).json({ error: "Status aduan tidak valid" });
    }

    const updated = await prisma.aduan.update({
      where: { id: aduanId },
      data: { status }
    });

    await logActivity(req.user.id, "aduan_status", {
      id: aduanId,
      status,
      adminName: req.user.nama || "Admin",
      adminWallet: req.user.suiAddress
    });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/aduan/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const aduanId = parseInt(req.params.id);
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
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/aduan/comment/:id/hide', authenticateJWT, adminOnly, async (req, res) => {
  try {
    const commentId = parseInt(req.params.id);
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
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => console.log(`Backend running on port ${PORT}`));
