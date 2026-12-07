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

export interface AduanComment {
	id: number;
	aduanId: number;
	userId: number;
	text: string;
	isHidden?: boolean;
	createdAt: string;
	user?: {
		id: number;
		nama?: string | null;
	};
}

export interface Aduan {
	id: number;
	userId: number;
	kategori: string;
	isi: string;
	foto?: string | null;
	status: "baru" | "diproses" | "selesai" | string;
	isHidden?: boolean;
	createdAt: string;
	user?: {
		id: number;
		nama?: string | null;
		suiAddress?: string | null;
	};
	comments?: AduanComment[];
}
