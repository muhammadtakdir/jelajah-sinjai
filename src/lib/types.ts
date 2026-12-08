export interface Lokasi {
	id: number;
	nama: string;
	kategori: string;
	deskripsi: string;
	latitude: number;
	longitude: number;
	foto?: string;
	fotoUtama?: string;
	status?: number | string;
	suiAddress?: string;
	owner?: {
		id: number;
		nama: string;
		suiAddress: string;
	};
	created_at?: string;
	updated_at?: string;
}

export interface CheckInPayload {
	suiAddress: string;
	lokasiId: number;
	fotoUser?: string;
	komentar?: string;
}

export const ADUAN_CATEGORIES = [
	"Layanan Publik",
	"Sarana/Prasarana Umum",
	"Kebersihan/Lingkungan",
	"Kejadian",
] as const;

export type AduanCategory = (typeof ADUAN_CATEGORIES)[number];

export interface OpdItem {
	id: number;
	nama: string;
	createdAt?: string;
}

export interface AduanComment {
	id: number;
	aduanId: number;
	userId?: number;
	text: string;
	isHidden?: boolean;
	createdAt: string;
	user?: {
		id?: number;
		nama?: string | null;
	};
}

export interface Aduan {
	id: number;
	ticketCode?: string;
	userId?: number;
	kategori: string;
	isi: string;
	foto?: string | null;
	status: "baru" | "diproses" | "selesai" | string;
	isAnonymous?: boolean;
	latitude?: number | null;
	longitude?: number | null;
	lokasiSumber?: "foto" | "kamera" | "gps" | string | null;
	instansi?: string | null;
	tanggapan?: string | null;
	fotoTindakLanjut?: string | null;
	diprosesAt?: string | null;
	selesaiAt?: string | null;
	isHidden?: boolean;
	createdAt: string;
	updatedAt?: string;
	isMine?: boolean;
	pelapor?: {
		nama: string;
	};
	user?: {
		id?: number;
		nama?: string | null;
		suiAddress?: string | null;
	};
	comments?: AduanComment[];
}

export interface AduanRekapSummary {
	total: number;
	baru: number;
	diproses: number;
	selesai: number;
	completionRate: number;
	avgResolutionHours: number | null;
}

export interface AduanRekapKategoriRow {
	kategori: string;
	baru: number;
	diproses: number;
	selesai: number;
	total: number;
	completionRate: number;
}

export interface AduanRekapInstansiRow {
	instansi: string;
	isUnassigned: boolean;
	baru: number;
	diproses: number;
	selesai: number;
	total: number;
	completionRate: number;
	avgResolutionHours: number | null;
}

export interface AduanRekapTrendRow {
	month: string;
	baru: number;
	diproses: number;
	selesai: number;
	total: number;
}

export interface AduanRekapResponse {
	summary: AduanRekapSummary;
	byKategori: AduanRekapKategoriRow[];
	byInstansi: AduanRekapInstansiRow[];
	monthlyTrend: AduanRekapTrendRow[];
}
