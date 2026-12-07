// src/lib/moderation.ts

export const ALLOWED_IMAGE_TYPES = [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
] as const;

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export function validateImageFile(file: File): { valid: boolean; reason?: string } {
    if (!ALLOWED_IMAGE_TYPES.includes(file.type as (typeof ALLOWED_IMAGE_TYPES)[number])) {
        return { valid: false, reason: "Format file harus JPG, PNG, WEBP, atau GIF." };
    }
    if (file.size > MAX_UPLOAD_BYTES) {
        return { valid: false, reason: "Ukuran foto maksimal 8 MB." };
    }
    return { valid: true };
}

function isPrivateOrLocalHost(hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
        h === "localhost" ||
        h === "127.0.0.1" ||
        h === "::1" ||
        h.startsWith("10.") ||
        h.startsWith("192.168.") ||
        h.startsWith("169.254.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    );
}

export function sanitizeImageUrl(src?: string | null, allowDataImage = false): string | null {
    if (!src || typeof src !== "string") return null;
    const trimmed = src.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith("/uploads/")) {
        if (!/^\/uploads\/[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(trimmed) || trimmed.includes("..")) {
            return null;
        }
        const baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL?.replace("/api", "") || "https://db.sinjaikab.go.id/wisata";
        return `${baseUrl}${trimmed}`;
    }

    if (allowDataImage && /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,/i.test(trimmed)) {
        return trimmed;
    }

    try {
        const candidate = trimmed.startsWith("ipfs://")
            ? `https://ipfs.io/ipfs/${trimmed.slice(7)}`
            : trimmed;
        const parsed = new URL(candidate);
        if (parsed.protocol !== "https:" || isPrivateOrLocalHost(parsed.hostname)) {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

const BAD_WORDS = [
    "anjing", "babi", "bangsat", "tolol", "goblok", "idiot", "kontol", "memek", "porn", "sex", "judi", "slot", "gacor", 
    "casino", "penipu", "fuck", "shit", "asshole"
];

const AD_WORDS = [
    "cek ig kami", "jual murah", "promo slot", "kunjungi link", "berlangganan sekarang", "gratis ongkir", "wa ke", "whatsapp kami"
];

/**
 * Validates text against bad words, ads, and repetition.
 * Returns { valid: boolean, reason?: string }
 */
export function validateContent(text: string, previousTexts: string[] = []): { valid: boolean, reason?: string } {
    const cleanText = text.toLowerCase().trim();

    if (!cleanText) return { valid: false, reason: "Konten tidak boleh kosong." };

    // 1. Check Profanity
    for (const word of BAD_WORDS) {
        if (cleanText.includes(word)) {
            return { valid: false, reason: "Konten mengandung kata-kata yang melanggar etika." };
        }
    }

    // 2. Check Ads
    for (const word of AD_WORDS) {
        if (cleanText.includes(word)) {
            return { valid: false, reason: "Konten terdeteksi sebagai iklan atau spam." };
        }
    }

    // 3. Check Repetitive (Spam)
    if (previousTexts.length > 0) {
        // Simple exact match spam check
        const isDuplicate = previousTexts.some(prev => prev.toLowerCase().trim() === cleanText);
        if (isDuplicate) {
            return { valid: false, reason: "Pesan berulang tidak diperbolehkan." };
        }
    }

    return { valid: true };
}

export function detectPII(text: string): { hasPII: boolean; types: string[] } {
    if (!text || typeof text !== "string") {
        return { hasPII: false, types: [] };
    }
    const types: string[] = [];
    if (/\b\d{16}\b/.test(text)) {
        types.push("NIK");
    }
    if (/(?:\+62|62|0)[\s.-]*8[1-9](?:[\s.-]*\d){6,11}\b/.test(text)) {
        types.push("No. Telepon/WA");
    }
    if (/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(text)) {
        types.push("Email");
    }
    return { hasPII: types.length > 0, types };
}

export function sanitizeCsvCell(value: string | number | null | undefined): string {
    const raw = value === null || value === undefined ? "" : String(value);
    const trimmed = raw.trimStart();
    const formulaSafe = /^[=+\-@\t\r]/.test(trimmed) ? `'${raw}` : raw;
    return `"${formulaSafe.replace(/"/g, '""')}"`;
}
