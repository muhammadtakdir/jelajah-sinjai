"use client";

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	Megaphone,
	Plus,
	Camera,
	X,
	Loader2,
	Send,
	MessageCircle,
	Calendar,
	EyeOff,
	Trash2,
	ShieldCheck,
	AlertTriangle,
	Building2,
	CheckCircle2,
	Clock,
	BarChart3,
	ListFilter,
	Download,
	Edit3,
	Check,
	Wrench,
	UserCheck,
	ArrowRightLeft,
} from "lucide-react";
import { API_ENDPOINTS } from "@/lib/api";
import {
	ADUAN_CATEGORIES,
	Aduan,
	AduanRekapResponse,
	OpdItem,
} from "@/lib/types";
import { useGoogleUser } from "@/hooks/useGoogleUser";
import { useAdmin } from "@/hooks/useAdmin";
import { useLanguage } from "@/lib/LanguageContext";
import {
	detectPII,
	sanitizeCsvCell,
	sanitizeImageUrl,
	validateContent,
	validateImageFile,
} from "@/lib/moderation";
import { extractExifGps, getCurrentDeviceGps } from "@/lib/exifGps";
import CameraModal from "./CameraModal";
import { MapPin, Image as ImageIcon, Navigation, ExternalLink } from "lucide-react";

function resolveUploadUrl(src?: string | null) {
	return sanitizeImageUrl(src);
}

const CATEGORY_BADGE_STYLE: Record<string, string> = {
	"Layanan Publik": "bg-blue-50 text-blue-700 border-blue-200",
	"Sarana/Prasarana Umum": "bg-amber-50 text-amber-700 border-amber-200",
	"Kebersihan/Lingkungan": "bg-emerald-50 text-emerald-700 border-emerald-200",
	"Kejadian": "bg-rose-50 text-rose-700 border-rose-200",
};

const STATUS_BADGE_STYLE: Record<string, string> = {
	baru: "bg-slate-100 text-slate-700 border-slate-200",
	diproses: "bg-amber-100 text-amber-800 border-amber-200",
	selesai: "bg-emerald-100 text-emerald-800 border-emerald-200",
};

function formatDurationHuman(
	startIso?: string | null,
	endIso?: string | null,
	lang: string = "id"
): string | null {
	if (!startIso || !endIso) return null;
	const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
	if (!Number.isFinite(ms) || ms < 0) return null;
	const totalMinutes = Math.round(ms / 60000);
	if (totalMinutes < 60) {
		return lang === "id" ? `${Math.max(1, totalMinutes)} mnt` : `${Math.max(1, totalMinutes)} min`;
	}
	const totalHours = Math.floor(totalMinutes / 60);
	const remMin = totalMinutes % 60;
	if (totalHours < 24) {
		return remMin > 0
			? lang === "id"
				? `${totalHours}j ${remMin}m`
				: `${totalHours}h ${remMin}m`
			: lang === "id"
			? `${totalHours} jam`
			: `${totalHours} hrs`;
	}
	const days = Math.floor(totalHours / 24);
	const remHours = totalHours % 24;
	return remHours > 0
		? lang === "id"
			? `${days}h ${remHours}j`
			: `${days}d ${remHours}h`
		: lang === "id"
		? `${days} hari`
		: `${days} days`;
}

function formatAvgHours(hours: number | null | undefined, lang: string = "id"): string {
	if (hours === null || hours === undefined || !Number.isFinite(hours)) return "-";
	if (hours < 1) {
		const mins = Math.max(1, Math.round(hours * 60));
		return lang === "id" ? `${mins} mnt` : `${mins} min`;
	}
	if (hours < 24) {
		return lang === "id" ? `${hours.toFixed(1)} jam` : `${hours.toFixed(1)} hrs`;
	}
	const days = hours / 24;
	return lang === "id" ? `${days.toFixed(1)} hari` : `${days.toFixed(1)} days`;
}

export default function AduanSection() {
	const { t, lang } = useLanguage();
	const { user, isAuthenticated, login, authFetch } = useGoogleUser();
	const { isAdmin } = useAdmin();
	const queryClient = useQueryClient();

	// Navigation & Filters
	const [subTab, setSubTab] = useState<"list" | "monitoring">("list");
	const [selectedCategory, setSelectedCategory] = useState<string>("Semua");
	const [selectedStatus, setSelectedStatus] = useState<string>("Semua");
	const [selectedInstansi, setSelectedInstansi] = useState<string>("Semua");
	const [onlyMine, setOnlyMine] = useState<boolean>(false);

	// Monitoring period filter ("all" | "this_month" | "YYYY-MM")
	const [periodMode, setPeriodMode] = useState<"all" | "this_month" | "custom_month">("all");
	const [customMonth, setCustomMonth] = useState<string>(() => {
		const now = new Date();
		return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
	});

	// Create Aduan Modal state (Privacy by Default: isAnonymous = true)
	const [isCreateOpen, setIsCreateOpen] = useState(false);
	const [kategori, setKategori] = useState<string>(ADUAN_CATEGORIES[0]);
	const [isi, setIsi] = useState("");
	const [isAnonymous, setIsAnonymous] = useState<boolean>(true);
	const [fotoUrl, setFotoUrl] = useState("");
	const [fotoPreview, setFotoPreview] = useState("");
	const [uploadingFoto, setUploadingFoto] = useState(false);
	const [aduanCoords, setAduanCoords] = useState<{
		latitude: number;
		longitude: number;
		sumber: "foto" | "kamera" | "gps";
	} | null>(null);
	const [detectingLocation, setDetectingLocation] = useState(false);
	const [noExifHint, setNoExifHint] = useState(false);
	const [isCreateCameraOpen, setIsCreateCameraOpen] = useState(false);

	// Comments & Lightbox
	const [commentInputs, setCommentInputs] = useState<Record<number, string>>({});
	const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);

	// Admin Tindak Lanjut / Disposisi Modal
	const [editingAduan, setEditingAduan] = useState<Aduan | null>(null);
	const [followUpStatus, setFollowUpStatus] = useState<string>("diproses");
	const [followUpInstansiMode, setFollowUpInstansiMode] = useState<"select" | "manual">("select");
	const [followUpInstansi, setFollowUpInstansi] = useState<string>("");
	const [followUpTanggapan, setFollowUpTanggapan] = useState<string>("");
	const [followUpFotoUrl, setFollowUpFotoUrl] = useState<string>("");
	const [followUpFotoPreview, setFollowUpFotoPreview] = useState<string>("");
	const [uploadingFollowUpFoto, setUploadingFollowUpFoto] = useState(false);
	const [isFollowUpCameraOpen, setIsFollowUpCameraOpen] = useState(false);
	const followUpFileInputRef = useRef<HTMLInputElement>(null);

	// Admin OPD Management Modal
	const [isOpdManagerOpen, setIsOpdManagerOpen] = useState(false);
	const [newOpdName, setNewOpdName] = useState("");
	const [editingOpdId, setEditingOpdId] = useState<number | null>(null);
	const [editingOpdName, setEditingOpdName] = useState("");

	const activeRekapMonth = useMemo(() => {
		if (periodMode === "this_month") {
			const now = new Date();
			return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
		}
		if (periodMode === "custom_month" && /^\d{4}-(0[1-9]|1[0-2])$/.test(customMonth)) {
			return customMonth;
		}
		return "";
	}, [periodMode, customMonth]);

	// Fetch Master OPD
	const { data: opdList } = useQuery<OpdItem[]>({
		queryKey: ["opd"],
		queryFn: async () => {
			const res = await fetch(API_ENDPOINTS.OPD);
			if (!res.ok) throw new Error("Failed to fetch OPD list");
			return res.json();
		},
	});

	// Fetch Public Rekap (selalu aktif untuk ringkasan strip atas & dashboard monitoring)
	const { data: rekapData, isLoading: isRekapLoading } = useQuery<AduanRekapResponse>({
		queryKey: ["aduan-rekap", activeRekapMonth],
		queryFn: async () => {
			const qs = activeRekapMonth
				? `?${new URLSearchParams({ month: activeRekapMonth }).toString()}`
				: "";
			const res = await fetch(`${API_ENDPOINTS.ADUAN_REKAP}${qs}`);
			if (!res.ok) throw new Error("Failed to fetch aduan recap");
			return res.json();
		},
	});

	// Fetch Aduan List
	const { data: aduanList, isLoading } = useQuery<Aduan[]>({
		queryKey: [
			"aduan",
			selectedCategory,
			selectedStatus,
			selectedInstansi,
			onlyMine,
			user?.jwt ? "auth" : "anon",
		],
		queryFn: async () => {
			const params = new URLSearchParams();
			if (selectedCategory !== "Semua") params.set("kategori", selectedCategory);
			if (selectedStatus !== "Semua") params.set("status", selectedStatus);
			if (selectedInstansi !== "Semua") params.set("instansi", selectedInstansi);
			if (onlyMine && user?.jwt) params.set("mine", "true");

			const qs = params.toString() ? `?${params.toString()}` : "";
			const res = await fetch(`${API_ENDPOINTS.ADUAN}${qs}`, {
				headers: user?.jwt ? { Authorization: `Bearer ${user.jwt}` } : undefined,
			});
			if (!res.ok) throw new Error("Failed to fetch aduan");
			return res.json();
		},
	});

	const invalidateAllAduanQueries = () => {
		queryClient.invalidateQueries({ queryKey: ["aduan"] });
		queryClient.invalidateQueries({ queryKey: ["aduan-rekap"] });
		queryClient.invalidateQueries({ queryKey: ["opd"] });
	};

	// Create Aduan
	const createAduanMutation = useMutation({
		mutationFn: async () => {
			if (!user?.jwt) throw new Error(t.aduan_login_create);
			const check = validateContent(isi);
			if (!check.valid) throw new Error(check.reason);

			const res = await authFetch(API_ENDPOINTS.ADUAN, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					kategori,
					isi: isi.trim(),
					foto: fotoUrl || null,
					isAnonymous,
					latitude: aduanCoords?.latitude ?? null,
					longitude: aduanCoords?.longitude ?? null,
					lokasiSumber: aduanCoords?.sumber ?? null,
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || t.aduan_error);
			return data;
		},
		onSuccess: () => {
			invalidateAllAduanQueries();
			setIsi("");
			setIsAnonymous(true);
			setFotoUrl("");
			setFotoPreview("");
			setAduanCoords(null);
			setNoExifHint(false);
			setKategori(ADUAN_CATEGORIES[0]);
			setIsCreateOpen(false);
			alert(t.aduan_success);
		},
		onError: (err: any) => {
			alert(err?.message || t.aduan_error);
		},
	});

	// Comment Mutation
	const commentMutation = useMutation({
		mutationFn: async ({ aduanId, text }: { aduanId: number; text: string }) => {
			if (!user?.jwt) throw new Error(t.aduan_login_comment);
			const check = validateContent(text);
			if (!check.valid) throw new Error(check.reason);

			const res = await authFetch(API_ENDPOINTS.ADUAN_COMMENT(aduanId), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ text: text.trim() }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Failed to send comment");
			return { aduanId, data };
		},
		onSuccess: ({ aduanId }) => {
			setCommentInputs((prev) => ({ ...prev, [aduanId]: "" }));
			queryClient.invalidateQueries({ queryKey: ["aduan"] });
		},
		onError: (err: any) => {
			alert(err?.message || "Failed to send comment");
		},
	});

	// Admin Follow-Up & OPD Assignment Mutation
	const followUpMutation = useMutation({
		mutationFn: async () => {
			if (!user?.jwt || !editingAduan) throw new Error("Unauthorized");
			if (followUpTanggapan.trim()) {
				const check = validateContent(followUpTanggapan);
				if (!check.valid) throw new Error(check.reason);
			}
			const cleanInstansi = followUpInstansi.trim();
			if (cleanInstansi) {
				const opdCheck = validateContent(cleanInstansi);
				if (!opdCheck.valid) throw new Error(opdCheck.reason);
			}

			const res = await authFetch(API_ENDPOINTS.ADUAN_STATUS(editingAduan.id), {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					status: followUpStatus,
					instansi: cleanInstansi || null,
					tanggapan: followUpTanggapan.trim() || null,
					fotoTindakLanjut: followUpFotoUrl || null,
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || t.gagal_admin_aksi);
			return data;
		},
		onSuccess: () => {
			invalidateAllAduanQueries();
			setEditingAduan(null);
			alert(t.aksi_admin_berhasil);
		},
		onError: (err: any) => {
			alert(err?.message || t.gagal_admin_aksi);
		},
	});

	// Hide Moderation Mutation
	const hideMutation = useMutation({
		mutationFn: async ({
			type,
			id,
		}: {
			type: "aduan" | "comment";
			id: number;
		}) => {
			if (!user?.jwt) throw new Error("Unauthorized");
			const url =
				type === "aduan"
					? API_ENDPOINTS.ADUAN_HIDE(id)
					: API_ENDPOINTS.ADUAN_COMMENT_HIDE(id);
			const res = await authFetch(url, {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ isHidden: true }),
			});
			if (!res.ok) throw new Error(t.gagal_moderasi);
			return res.json();
		},
		onSuccess: () => {
			invalidateAllAduanQueries();
			alert(t.konten_dimoderasi);
		},
		onError: (err: any) => {
			alert(err?.message || t.gagal_moderasi);
		},
	});

	// Admin OPD CRUD Mutations
	const createOpdMutation = useMutation({
		mutationFn: async (nama: string) => {
			if (!user?.jwt) throw new Error("Unauthorized");
			const check = validateContent(nama);
			if (!check.valid) throw new Error(check.reason);
			const res = await authFetch(API_ENDPOINTS.OPD, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ nama: nama.trim() }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || t.gagal_admin_aksi);
			return data;
		},
		onSuccess: () => {
			setNewOpdName("");
			queryClient.invalidateQueries({ queryKey: ["opd"] });
		},
		onError: (err: any) => alert(err?.message || t.gagal_admin_aksi),
	});

	const updateOpdMutation = useMutation({
		mutationFn: async ({ id, nama }: { id: number; nama: string }) => {
			if (!user?.jwt) throw new Error("Unauthorized");
			const check = validateContent(nama);
			if (!check.valid) throw new Error(check.reason);
			const res = await authFetch(API_ENDPOINTS.OPD_DETAIL(id), {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ nama: nama.trim() }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || t.gagal_admin_aksi);
			return data;
		},
		onSuccess: () => {
			setEditingOpdId(null);
			setEditingOpdName("");
			invalidateAllAduanQueries();
		},
		onError: (err: any) => alert(err?.message || t.gagal_admin_aksi),
	});

	const deleteOpdMutation = useMutation({
		mutationFn: async (id: number) => {
			if (!user?.jwt) throw new Error("Unauthorized");
			const res = await authFetch(API_ENDPOINTS.OPD_DETAIL(id), {
				method: "DELETE",
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || t.gagal_admin_aksi);
			return data;
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["opd"] });
		},
		onError: (err: any) => alert(err?.message || t.gagal_admin_aksi),
	});

	// Upload Helper (shared between Create Aduan photo & Admin After photo)
	const uploadProtectedImage = async (
		file: File,
		onStart: (previewDataUrl: string) => void,
		onSuccessUrl: (url: string) => void,
		onFail: () => void,
		onDone: () => void
	) => {
		const fileCheck = validateImageFile(file);
		if (!fileCheck.valid) {
			alert(fileCheck.reason);
			return;
		}
		if (!user?.jwt) {
			alert(t.aduan_login_create);
			return;
		}

		const reader = new FileReader();
		reader.onloadend = () => onStart(reader.result as string);
		reader.readAsDataURL(file);

		const uploadData = new FormData();
		uploadData.append("foto", file);

		try {
			const res = await authFetch(API_ENDPOINTS.UPLOAD, {
				method: "POST",
				body: uploadData,
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Upload failed");
			onSuccessUrl(data.url);
		} catch (err: any) {
			console.error("Upload photo error:", err);
			alert(err?.message || "Gagal mengunggah foto.");
			onFail();
		} finally {
			onDone();
		}
	};

	const processAduanFile = async (file: File, origin: "gallery" | "camera") => {
		setUploadingFoto(true);
		uploadProtectedImage(
			file,
			(preview) => setFotoPreview(preview),
			(url) => setFotoUrl(url),
			() => {
				setFotoPreview("");
				setFotoUrl("");
			},
			() => setUploadingFoto(false)
		);

		setDetectingLocation(true);
		setNoExifHint(false);
		try {
			const exifCoords = await extractExifGps(file);
			if (exifCoords) {
				setAduanCoords({ ...exifCoords, sumber: "foto" });
				return;
			}
			if (origin === "camera") {
				const liveGps = await getCurrentDeviceGps();
				if (liveGps) {
					setAduanCoords({ ...liveGps, sumber: "kamera" });
					return;
				}
			}
			if (!aduanCoords) {
				setNoExifHint(true);
			}
		} finally {
			setDetectingLocation(false);
		}
	};

	const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		processAduanFile(file, "gallery");
	};

	const handleManualDeviceGps = async () => {
		setDetectingLocation(true);
		setNoExifHint(false);
		try {
			const coords = await getCurrentDeviceGps();
			if (!coords) {
				alert(t.gps_error);
				return;
			}
			setAduanCoords({ ...coords, sumber: "gps" });
		} finally {
			setDetectingLocation(false);
		}
	};

	const processFollowUpFile = (file: File) => {
		setUploadingFollowUpFoto(true);
		uploadProtectedImage(
			file,
			(preview) => setFollowUpFotoPreview(preview),
			(url) => setFollowUpFotoUrl(url),
			() => {
				setFollowUpFotoPreview("");
				setFollowUpFotoUrl(editingAduan?.fotoTindakLanjut || "");
			},
			() => setUploadingFollowUpFoto(false)
		);
	};

	const handleFollowUpPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		processFollowUpFile(file);
	};

	const openCreateModal = () => {
		if (!isAuthenticated) {
			alert(t.aduan_login_create);
			return;
		}
		setIsCreateOpen(true);
	};

	const openFollowUpModal = (aduan: Aduan) => {
		setEditingAduan(aduan);
		setFollowUpStatus(aduan.status || "baru");
		const existingInstansi = aduan.instansi || "";
		const knownInList = Boolean(
			existingInstansi &&
				opdList?.some((o) => o.nama.toLowerCase() === existingInstansi.toLowerCase())
		);
		setFollowUpInstansiMode(!existingInstansi || knownInList ? "select" : "manual");
		setFollowUpInstansi(existingInstansi);
		setFollowUpTanggapan(aduan.tanggapan || "");
		setFollowUpFotoUrl(aduan.fotoTindakLanjut || "");
		setFollowUpFotoPreview(resolveUploadUrl(aduan.fotoTindakLanjut) || "");
	};

	const formatDateTime = (iso: string) =>
		new Date(iso).toLocaleString(lang === "id" ? "id-ID" : "en-US", {
			day: "numeric",
			month: "short",
			year: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});

	const getStatusLabel = (status: string) => {
		if (status === "diproses") return t.status_diproses;
		if (status === "selesai") return t.status_selesai;
		return t.status_baru;
	};

	// Export Non-PII Recap CSV
	const handleDownloadCsv = () => {
		if (!rekapData) return;
		const lines: string[] = [];
		lines.push(
			[
				sanitizeCsvCell("Bagian"),
				sanitizeCsvCell("Nama OPD / Kategori"),
				sanitizeCsvCell("Baru"),
				sanitizeCsvCell("Diproses"),
				sanitizeCsvCell("Selesai"),
				sanitizeCsvCell("Total"),
				sanitizeCsvCell("% Selesai"),
				sanitizeCsvCell("Rata-rata Jam Selesai"),
			].join(",")
		);

		for (const row of rekapData.byInstansi) {
			lines.push(
				[
					sanitizeCsvCell("OPD/Instansi"),
					sanitizeCsvCell(row.instansi),
					sanitizeCsvCell(row.baru),
					sanitizeCsvCell(row.diproses),
					sanitizeCsvCell(row.selesai),
					sanitizeCsvCell(row.total),
					sanitizeCsvCell(`${row.completionRate}%`),
					sanitizeCsvCell(row.avgResolutionHours ?? "-"),
				].join(",")
			);
		}

		for (const row of rekapData.byKategori) {
			lines.push(
				[
					sanitizeCsvCell("Kategori"),
					sanitizeCsvCell(row.kategori),
					sanitizeCsvCell(row.baru),
					sanitizeCsvCell(row.diproses),
					sanitizeCsvCell(row.selesai),
					sanitizeCsvCell(row.total),
					sanitizeCsvCell(`${row.completionRate}%`),
					sanitizeCsvCell("-"),
				].join(",")
			);
		}

		const csvContent = "\uFEFF" + lines.join("\n");
		const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `rekap-aduan-sinjai-${activeRekapMonth || "semua"}.csv`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);
	};

	const isiPiiCheck = useMemo(() => detectPII(isi), [isi]);
	const tanggapanPiiCheck = useMemo(
		() => detectPII(followUpTanggapan),
		[followUpTanggapan]
	);

	// SVG Donut Geometry
	const donutStats = useMemo(() => {
		const total = rekapData?.summary.total || 0;
		const baru = rekapData?.summary.baru || 0;
		const diproses = rekapData?.summary.diproses || 0;
		const selesai = rekapData?.summary.selesai || 0;
		const radius = 42;
		const circumference = 2 * Math.PI * radius;
		if (total === 0) {
			return {
				radius,
				circumference,
				selesaiLen: 0,
				diprosesLen: 0,
				baruLen: 0,
			};
		}
		return {
			radius,
			circumference,
			selesaiLen: (selesai / total) * circumference,
			diprosesLen: (diproses / total) * circumference,
			baruLen: (baru / total) * circumference,
		};
	}, [rekapData]);

	return (
		<div className="max-w-4xl mx-auto pb-28 animate-in fade-in duration-300">
			{/* Header */}
			<div className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm border border-gray-100 mb-4">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
					<div className="flex items-start gap-3">
						<div className="bg-rose-50 text-rose-600 p-3 rounded-2xl shrink-0">
							<Megaphone size={24} />
						</div>
						<div>
							<h1 className="text-xl sm:text-2xl font-bold text-gray-900">
								{t.aduan_title}
							</h1>
							<p className="text-xs text-gray-500 mt-1">{t.aduan_subtitle}</p>
						</div>
					</div>
					<button
						onClick={openCreateModal}
						className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-3 rounded-2xl text-sm shadow-lg shadow-blue-100 transition-all active:scale-95 flex items-center justify-center gap-2 shrink-0"
					>
						<Plus size={18} />
						<span>{t.buat_aduan}</span>
					</button>
				</div>

				{/* Privacy / UU PDP Active Banner */}
				<div className="mt-4 bg-emerald-50/70 border border-emerald-100 rounded-2xl px-3.5 py-2.5 flex items-start gap-2.5">
					<ShieldCheck size={17} className="text-emerald-600 shrink-0 mt-0.5" />
					<div className="text-[11px] leading-relaxed text-emerald-900">
						<span className="font-bold">{t.pdp_badge_title}: </span>
						<span className="text-emerald-800">{t.pdp_badge_desc}</span>
					</div>
				</div>

				{/* Public Quick Summary Strip */}
				{rekapData && (
					<div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-4">
						<div className="bg-slate-50 rounded-2xl p-3 border border-slate-100">
							<p className="text-[11px] font-semibold text-slate-500">
								{t.total_aduan}
							</p>
							<p className="text-lg font-extrabold text-slate-900 mt-0.5">
								{rekapData.summary.total}
							</p>
						</div>
						<div className="bg-slate-50 rounded-2xl p-3 border border-slate-200/70">
							<p className="text-[11px] font-semibold text-slate-500">
								{t.status_baru}
							</p>
							<p className="text-lg font-extrabold text-slate-700 mt-0.5">
								{rekapData.summary.baru}
							</p>
						</div>
						<div className="bg-amber-50/70 rounded-2xl p-3 border border-amber-100">
							<p className="text-[11px] font-semibold text-amber-700">
								{t.status_diproses}
							</p>
							<p className="text-lg font-extrabold text-amber-800 mt-0.5">
								{rekapData.summary.diproses}
							</p>
						</div>
						<div className="bg-emerald-50/70 rounded-2xl p-3 border border-emerald-100">
							<p className="text-[11px] font-semibold text-emerald-700">
								{t.status_selesai} ({rekapData.summary.completionRate}%)
							</p>
							<p className="text-lg font-extrabold text-emerald-800 mt-0.5">
								{rekapData.summary.selesai}
							</p>
						</div>
					</div>
				)}
			</div>

			{/* Sub-Tab Switcher (Terbuka untuk Publik) */}
			<div className="bg-white p-1.5 rounded-2xl border border-gray-100 shadow-sm mb-4 grid grid-cols-2 gap-1.5">
				<button
					type="button"
					onClick={() => setSubTab("list")}
					className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold transition-all ${
						subTab === "list"
							? "bg-blue-600 text-white shadow-sm"
							: "text-gray-600 hover:bg-gray-50"
					}`}
				>
					<ListFilter size={16} />
					<span>{t.tab_daftar_aduan}</span>
				</button>
				<button
					type="button"
					onClick={() => setSubTab("monitoring")}
					className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold transition-all ${
						subTab === "monitoring"
							? "bg-blue-600 text-white shadow-sm"
							: "text-gray-600 hover:bg-gray-50"
					}`}
				>
					<BarChart3 size={16} />
					<span>{t.tab_monitoring_rekap}</span>
				</button>
			</div>

			{/* =========================================
			    VIEW 1: DAFTAR ADUAN & BEFORE/AFTER TRACKING
			    ========================================= */}
			{subTab === "list" && (
				<>
					{/* Filter Status & Laporan Saya */}
					<div className="flex flex-wrap items-center gap-2 mb-3">
						{["Semua", "baru", "diproses", "selesai"].map((st) => (
							<button
								key={st}
								type="button"
								onClick={() => setSelectedStatus(st)}
								className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all border ${
									selectedStatus === st
										? "bg-gray-900 text-white border-gray-900"
										: "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
								}`}
							>
								{st === "Semua" ? t.semua : getStatusLabel(st)}
							</button>
						))}

						{isAuthenticated && (
							<button
								type="button"
								onClick={() => setOnlyMine((prev) => !prev)}
								className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all border flex items-center gap-1.5 ${
									onlyMine
										? "bg-indigo-600 text-white border-indigo-600"
										: "bg-white text-indigo-700 border-indigo-200 hover:bg-indigo-50"
								}`}
							>
								<UserCheck size={13} />
								<span>{t.laporan_saya}</span>
							</button>
						)}

						<div className="ml-auto flex items-center gap-2">
							<select
								value={selectedInstansi}
								onChange={(e) => setSelectedInstansi(e.target.value)}
								className="bg-white border border-gray-200 text-gray-700 text-xs font-semibold rounded-xl px-3 py-1.5 outline-none focus:ring-2 focus:ring-blue-500 max-w-[200px]"
							>
								<option value="Semua">{t.semua} OPD</option>
								<option value="__BELUM__">{t.belum_didisposisi}</option>
								{opdList?.map((opd) => (
									<option key={opd.id} value={opd.nama}>
										{opd.nama}
									</option>
								))}
							</select>

							{isAdmin && (
								<button
									type="button"
									onClick={() => setIsOpdManagerOpen(true)}
									className="bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 text-xs font-bold px-3 py-1.5 rounded-xl flex items-center gap-1.5"
								>
									<Building2 size={13} className="text-blue-600" />
									<span className="hidden sm:inline">{t.kelola_daftar_opd}</span>
								</button>
							)}
						</div>
					</div>

					{/* Category Filter */}
					<div className="flex gap-2 overflow-x-auto pb-3 mb-4 no-scrollbar">
						<button
							onClick={() => setSelectedCategory("Semua")}
							className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all border ${
								selectedCategory === "Semua"
									? "bg-blue-600 text-white border-blue-600 shadow-sm"
									: "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
							}`}
						>
							{t.semua}
						</button>
						{ADUAN_CATEGORIES.map((cat) => (
							<button
								key={cat}
								onClick={() => setSelectedCategory(cat)}
								className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all border ${
									selectedCategory === cat
										? "bg-blue-600 text-white border-blue-600 shadow-sm"
										: "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
								}`}
							>
								{cat}
							</button>
						))}
					</div>

					{/* Aduan Feed */}
					{isLoading ? (
						<div className="bg-white rounded-3xl p-12 text-center border border-gray-100">
							<Loader2 className="animate-spin text-blue-600 mx-auto mb-2" size={28} />
							<p className="text-xs text-gray-400 font-medium">{t.loading}</p>
						</div>
					) : !aduanList || aduanList.length === 0 ? (
						<div className="bg-white rounded-3xl p-12 text-center border border-gray-100">
							<Megaphone size={40} className="mx-auto text-gray-200 mb-3" />
							<p className="text-sm text-gray-400 font-medium">{t.aduan_empty}</p>
						</div>
					) : (
						<div className="space-y-5">
							{aduanList.map((aduan) => {
								const beforePhoto = resolveUploadUrl(aduan.foto);
								const afterPhoto = resolveUploadUrl(aduan.fotoTindakLanjut);
								const categoryStyle =
									CATEGORY_BADGE_STYLE[aduan.kategori] ||
									"bg-gray-50 text-gray-700 border-gray-200";
								const statusStyle =
									STATUS_BADGE_STYLE[aduan.status] || STATUS_BADGE_STYLE.baru;
								const commentValue = commentInputs[aduan.id] || "";
								const commentPii = detectPII(commentValue);
								const ticket =
									aduan.ticketCode || `ADU-${String(aduan.id).padStart(4, "0")}`;
								const reporterDisplay = aduan.isAnonymous
									? t.pelapor_anonim
									: aduan.pelapor?.nama || aduan.user?.nama || t.pelapor_anonim;
								const durationLabel = formatDurationHuman(
									aduan.createdAt,
									aduan.selesaiAt,
									lang
								);
								const hasAfterSection = Boolean(
									aduan.instansi ||
										aduan.tanggapan ||
										afterPhoto ||
										aduan.status !== "baru"
								);

								return (
									<div
										key={aduan.id}
										className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden"
									>
										<div className="p-5 sm:p-6">
											{/* Card Top Badges */}
											<div className="flex flex-wrap items-center justify-between gap-2 mb-3">
												<div className="flex flex-wrap items-center gap-1.5">
													<span className="text-[11px] font-mono font-bold px-2.5 py-1 rounded-full bg-gray-100 text-gray-700">
														#{ticket}
													</span>
													<span
														className={`text-[11px] font-bold px-3 py-1 rounded-full border ${categoryStyle}`}
													>
														{aduan.kategori}
													</span>
													{aduan.isMine && (
														<span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
															{t.badge_laporan_anda}
														</span>
													)}
												</div>

												<div className="flex items-center gap-2">
													<span
														className={`text-[11px] font-bold px-3 py-1 rounded-full border ${statusStyle}`}
													>
														{getStatusLabel(aduan.status)}
													</span>
													{isAdmin && (
														<>
															<button
																type="button"
																onClick={() => openFollowUpModal(aduan)}
																className="text-[11px] font-bold px-3 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 transition-colors flex items-center gap-1"
															>
																<Wrench size={12} />
																<span>Disposisi</span>
															</button>
															<button
																type="button"
																onClick={() => {
																	if (confirm("Sembunyikan aduan ini?")) {
																		hideMutation.mutate({ type: "aduan", id: aduan.id });
																	}
																}}
																className="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50 transition-colors"
																title={t.sembunyikan}
															>
																<EyeOff size={15} />
															</button>
														</>
													)}
												</div>
											</div>

											{/* OPD & Reporter Metadata */}
											<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 mb-3">
												<div className="flex flex-wrap items-center gap-2">
													<span className="font-bold text-gray-800 inline-flex items-center gap-1.5">
														{aduan.isAnonymous && (
															<ShieldCheck
																size={14}
																className="text-emerald-600"
															/>
														)}
														{reporterDisplay}
													</span>
													<span className="text-gray-300">•</span>
													<span
														className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
															aduan.instansi
																? "bg-blue-50 text-blue-700"
																: "bg-gray-100 text-gray-500"
														}`}
													>
														<Building2 size={12} />
														{aduan.instansi || t.belum_didisposisi}
													</span>
												</div>
												<span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
													<Calendar size={12} />
													{formatDateTime(aduan.createdAt)}
												</span>
											</div>

											{typeof aduan.latitude === "number" &&
												typeof aduan.longitude === "number" && (
													<div className="mb-3">
														<a
															href={`https://www.google.com/maps?q=${aduan.latitude},${aduan.longitude}`}
															target="_blank"
															rel="noopener noreferrer"
															className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50/80 hover:bg-blue-100 border border-blue-100 px-3 py-1 rounded-full transition-colors"
														>
															<MapPin size={12} />
															<span>
																{t.lihat_lokasi_aduan} ({aduan.latitude.toFixed(4)},{" "}
																{aduan.longitude.toFixed(4)})
															</span>
															{aduan.lokasiSumber && (
																<span className="text-[10px] text-blue-500 font-bold">
																	•{" "}
																	{aduan.lokasiSumber === "foto"
																		? t.sumber_lokasi_foto
																		: aduan.lokasiSumber === "kamera"
																		? t.sumber_lokasi_kamera
																		: t.sumber_lokasi_gps}
																</span>
															)}
															<ExternalLink size={10} />
														</a>
													</div>
												)}

											{/* 3-Stage Progress Timeline */}
											<div className="grid grid-cols-3 gap-2 bg-slate-50/90 border border-slate-100 rounded-2xl p-3 mb-4 text-[11px]">
												<div className="flex items-start gap-1.5">
													<CheckCircle2
														size={14}
														className="text-blue-600 shrink-0 mt-0.5"
													/>
													<div className="min-w-0">
														<p className="font-bold text-gray-800">
															{t.waktu_dilaporkan}
														</p>
														<p className="text-gray-500 truncate">
															{formatDateTime(aduan.createdAt)}
														</p>
													</div>
												</div>

												<div className="flex items-start gap-1.5">
													<Clock
														size={14}
														className={`shrink-0 mt-0.5 ${
															aduan.diprosesAt
																? "text-amber-600"
																: "text-gray-300"
														}`}
													/>
													<div className="min-w-0">
														<p
															className={`font-bold ${
																aduan.diprosesAt
																	? "text-gray-800"
																	: "text-gray-400"
															}`}
														>
															{t.waktu_diproses}
														</p>
														<p className="text-gray-500 truncate">
															{aduan.diprosesAt
																? formatDateTime(aduan.diprosesAt)
																: "-"}
														</p>
													</div>
												</div>

												<div className="flex items-start gap-1.5">
													<CheckCircle2
														size={14}
														className={`shrink-0 mt-0.5 ${
															aduan.selesaiAt
																? "text-emerald-600"
																: "text-gray-300"
														}`}
													/>
													<div className="min-w-0">
														<p
															className={`font-bold ${
																aduan.selesaiAt
																	? "text-emerald-800"
																	: "text-gray-400"
															}`}
														>
															{t.waktu_selesai}
															{durationLabel ? ` (${durationLabel})` : ""}
														</p>
														<p className="text-gray-500 truncate">
															{aduan.selesaiAt
																? formatDateTime(aduan.selesaiAt)
																: "-"}
														</p>
													</div>
												</div>
											</div>

											{/* Before vs After Detailed Comparison */}
											{hasAfterSection ? (
												<div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
													{/* SEBELUM */}
													<div className="rounded-2xl border border-rose-100 bg-rose-50/30 p-3.5 flex flex-col justify-between">
														<div>
															<div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-rose-700 mb-2">
																<ArrowRightLeft size={13} />
																<span>{t.kondisi_awal_sebelum}</span>
															</div>
															<p className="text-sm text-gray-800 leading-relaxed whitespace-pre-line mb-3">
																{aduan.isi}
															</p>
														</div>
														{beforePhoto && (
															<div
																onClick={() => setLightboxUrl(beforePhoto)}
																className="rounded-xl overflow-hidden border border-rose-100 bg-white max-h-60 cursor-pointer group"
															>
																<img
																	src={beforePhoto}
																	alt={t.kondisi_awal_sebelum}
																	className="w-full max-h-60 object-cover group-hover:scale-[1.02] transition-transform"
																	loading="lazy"
																	referrerPolicy="no-referrer"
																/>
															</div>
														)}
													</div>

													{/* SESUDAH / TINDAK LANJUT */}
													<div
														className={`rounded-2xl border p-3.5 flex flex-col justify-between ${
															aduan.status === "selesai"
																? "border-emerald-200 bg-emerald-50/40"
																: "border-amber-200 bg-amber-50/40"
														}`}
													>
														<div>
															<div
																className={`flex items-center justify-between gap-2 text-[11px] font-extrabold uppercase tracking-wider mb-2 ${
																	aduan.status === "selesai"
																		? "text-emerald-700"
																		: "text-amber-700"
																}`}
															>
																<span>{t.tindak_lanjut_sesudah}</span>
																<span>{getStatusLabel(aduan.status)}</span>
															</div>

															{aduan.instansi && (
																<p className="text-xs font-bold text-gray-800 mb-1.5 flex items-center gap-1">
																	<Building2 size={13} className="text-blue-600" />
																	{aduan.instansi}
																</p>
															)}

															<p className="text-sm text-gray-800 leading-relaxed whitespace-pre-line mb-3">
																{aduan.tanggapan || (
																	<span className="text-xs italic text-gray-500">
																		{t.belum_ada_tanggapan}
																	</span>
																)}
															</p>
														</div>

														{afterPhoto && (
															<div
																onClick={() => setLightboxUrl(afterPhoto)}
																className="rounded-xl overflow-hidden border border-emerald-200 bg-white max-h-60 cursor-pointer group"
															>
																<img
																	src={afterPhoto}
																	alt={t.bukti_foto_selesai}
																	className="w-full max-h-60 object-cover group-hover:scale-[1.02] transition-transform"
																	loading="lazy"
																	referrerPolicy="no-referrer"
																/>
															</div>
														)}
													</div>
												</div>
											) : (
												<>
													<p className="text-sm text-gray-700 leading-relaxed whitespace-pre-line mb-4">
														{aduan.isi}
													</p>
													{beforePhoto && (
														<div
															onClick={() => setLightboxUrl(beforePhoto)}
															className="rounded-2xl overflow-hidden border border-gray-100 bg-gray-50 max-h-80 cursor-pointer group mb-3"
														>
															<img
																src={beforePhoto}
																alt={aduan.kategori}
																className="w-full max-h-80 object-cover group-hover:scale-[1.01] transition-transform"
																loading="lazy"
																referrerPolicy="no-referrer"
															/>
														</div>
													)}
													<p className="text-[11px] text-gray-400 italic">
														{t.belum_ada_tanggapan}
													</p>
												</>
											)}
										</div>

										{/* Comments Section */}
										<div className="bg-slate-50/80 border-t border-gray-100 p-4 sm:p-5 space-y-3">
											<div className="flex items-center gap-1.5 text-xs font-bold text-gray-600">
												<MessageCircle size={14} className="text-blue-600" />
												<span>
													{t.komentar} ({aduan.comments?.length || 0})
												</span>
											</div>

											{aduan.comments && aduan.comments.length > 0 && (
												<div className="space-y-2 max-h-60 overflow-y-auto pr-1">
													{aduan.comments.map((c) => (
														<div
															key={c.id}
															className="bg-white p-3 rounded-2xl border border-gray-100 flex items-start justify-between gap-2"
														>
															<div className="min-w-0 flex-1">
																<div className="flex items-center gap-2 mb-0.5">
																	<span className="text-xs font-bold text-gray-800">
																		{c.user?.nama || "Warga"}
																	</span>
																	<span className="text-[10px] text-gray-400">
																		{formatDateTime(c.createdAt)}
																	</span>
																</div>
																<p className="text-xs text-gray-600 whitespace-pre-line break-words">
																	{c.text}
																</p>
															</div>
															{isAdmin && (
																<button
																	onClick={() =>
																		hideMutation.mutate({ type: "comment", id: c.id })
																	}
																	className="p-1 text-gray-300 hover:text-red-500 transition-colors shrink-0"
																	title={t.sembunyikan}
																>
																	<EyeOff size={13} />
																</button>
															)}
														</div>
													))}
												</div>
											)}

											{isAuthenticated ? (
												<div className="space-y-1.5 pt-1">
													{commentPii.hasPII && (
														<div className="flex items-center gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl">
															<AlertTriangle size={13} className="shrink-0" />
															<span>
																{t.pdp_pii_warning.replace(
																	"{types}",
																	commentPii.types.join(", ")
																)}
															</span>
														</div>
													)}
													<div className="flex gap-2">
														<input
															type="text"
															value={commentValue}
															onChange={(e) =>
																setCommentInputs((prev) => ({
																	...prev,
																	[aduan.id]: e.target.value,
																}))
															}
															onKeyDown={(e) => {
																if (e.key === "Enter" && commentValue.trim()) {
																	commentMutation.mutate({
																		aduanId: aduan.id,
																		text: commentValue,
																	});
																}
															}}
															placeholder={t.tulis_komentar_aduan}
															className="flex-1 bg-white px-3.5 py-2.5 rounded-xl border border-gray-200 text-xs focus:ring-2 focus:ring-blue-500 outline-none"
														/>
														<button
															disabled={
																!commentValue.trim() || commentMutation.isPending
															}
															onClick={() =>
																commentMutation.mutate({
																	aduanId: aduan.id,
																	text: commentValue,
																})
															}
															className="bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2.5 rounded-xl disabled:opacity-40 transition-colors flex items-center justify-center"
														>
															{commentMutation.isPending ? (
																<Loader2 size={15} className="animate-spin" />
															) : (
																<Send size={15} />
															)}
														</button>
													</div>
												</div>
											) : (
												<button
													onClick={() => login()}
													className="text-xs font-semibold text-blue-600 hover:underline pt-1"
												>
													{t.aduan_login_comment}
												</button>
											)}
										</div>
									</div>
								);
							})}
						</div>
					)}
				</>
			)}

			{/* =========================================
			    VIEW 2: MONITORING & REKAP PUBLIK (GRAFIK + TABEL)
			    ========================================= */}
			{subTab === "monitoring" && (
				<div className="space-y-5">
					{/* Filter Periode + Unduh CSV */}
					<div className="bg-white rounded-3xl p-4 sm:p-5 shadow-sm border border-gray-100 flex flex-wrap items-center justify-between gap-3">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-xs font-bold text-gray-500 mr-1">
								{t.filter_periode}:
							</span>
							<button
								type="button"
								onClick={() => setPeriodMode("all")}
								className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
									periodMode === "all"
										? "bg-blue-600 text-white border-blue-600"
										: "bg-white text-gray-600 border-gray-200"
								}`}
							>
								{t.semua_waktu}
							</button>
							<button
								type="button"
								onClick={() => setPeriodMode("this_month")}
								className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
									periodMode === "this_month"
										? "bg-blue-600 text-white border-blue-600"
										: "bg-white text-gray-600 border-gray-200"
								}`}
							>
								{t.bulan_ini}
							</button>
							<input
								type="month"
								value={customMonth}
								onChange={(e) => {
									setCustomMonth(e.target.value);
									setPeriodMode("custom_month");
								}}
								className={`px-3 py-1.5 rounded-xl text-xs font-semibold border outline-none ${
									periodMode === "custom_month"
										? "border-blue-600 bg-blue-50 text-blue-800"
										: "border-gray-200 text-gray-700"
								}`}
							/>
						</div>

						<button
							type="button"
							disabled={!rekapData}
							onClick={handleDownloadCsv}
							className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold px-4 py-2 rounded-xl flex items-center gap-1.5 shadow-sm transition-colors"
						>
							<Download size={14} />
							<span>{t.unduh_csv}</span>
						</button>
					</div>

					{isRekapLoading || !rekapData ? (
						<div className="bg-white rounded-3xl p-12 text-center border border-gray-100">
							<Loader2 className="animate-spin text-blue-600 mx-auto mb-2" size={28} />
							<p className="text-xs text-gray-400 font-medium">{t.loading}</p>
						</div>
					) : (
						<>
							{/* Metrics Highlight */}
							<div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
								<div className="bg-white rounded-3xl p-4 border border-gray-100 shadow-sm">
									<p className="text-xs font-semibold text-gray-500">
										{t.total_aduan}
									</p>
									<p className="text-2xl font-extrabold text-gray-900 mt-1">
										{rekapData.summary.total}
									</p>
								</div>
								<div className="bg-white rounded-3xl p-4 border border-gray-100 shadow-sm">
									<p className="text-xs font-semibold text-gray-500">
										{t.tingkat_penyelesaian}
									</p>
									<p className="text-2xl font-extrabold text-emerald-600 mt-1">
										{rekapData.summary.completionRate}%
									</p>
								</div>
								<div className="col-span-2 sm:col-span-1 bg-white rounded-3xl p-4 border border-gray-100 shadow-sm">
									<p className="text-xs font-semibold text-gray-500">
										{t.rata_waktu_selesai}
									</p>
									<p className="text-2xl font-extrabold text-blue-600 mt-1">
										{formatAvgHours(rekapData.summary.avgResolutionHours, lang)}
									</p>
								</div>
							</div>

							{/* Charts Grid */}
							<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
								{/* Donut Chart Status */}
								<div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm">
									<h3 className="text-sm font-bold text-gray-900 mb-4">
										{t.grafik_status}
									</h3>
									<div className="flex items-center gap-6">
										<div className="relative w-32 h-32 shrink-0">
											<svg viewBox="0 0 120 120" className="w-full h-full -rotate-90">
												<circle
													cx="60"
													cy="60"
													r={donutStats.radius}
													fill="transparent"
													stroke="#e2e8f0"
													strokeWidth="16"
												/>
												{rekapData.summary.total > 0 && (
													<>
														<circle
															cx="60"
															cy="60"
															r={donutStats.radius}
															fill="transparent"
															stroke="#10b981"
															strokeWidth="16"
															strokeDasharray={`${donutStats.selesaiLen} ${donutStats.circumference}`}
															strokeDashoffset={0}
														/>
														<circle
															cx="60"
															cy="60"
															r={donutStats.radius}
															fill="transparent"
															stroke="#f59e0b"
															strokeWidth="16"
															strokeDasharray={`${donutStats.diprosesLen} ${donutStats.circumference}`}
															strokeDashoffset={-donutStats.selesaiLen}
														/>
														<circle
															cx="60"
															cy="60"
															r={donutStats.radius}
															fill="transparent"
															stroke="#64748b"
															strokeWidth="16"
															strokeDasharray={`${donutStats.baruLen} ${donutStats.circumference}`}
															strokeDashoffset={
																-(donutStats.selesaiLen + donutStats.diprosesLen)
															}
														/>
													</>
												)}
											</svg>
											<div className="absolute inset-0 flex flex-col items-center justify-center">
												<span className="text-lg font-extrabold text-gray-900">
													{rekapData.summary.completionRate}%
												</span>
												<span className="text-[10px] font-semibold text-gray-400">
													{t.status_selesai}
												</span>
											</div>
										</div>

										<div className="flex-1 space-y-2.5 text-xs">
											<div className="flex items-center justify-between">
												<span className="flex items-center gap-2 font-semibold text-gray-700">
													<span className="w-3 h-3 rounded-full bg-slate-500" />
													{t.status_baru}
												</span>
												<span className="font-bold text-gray-900">
													{rekapData.summary.baru}
												</span>
											</div>
											<div className="flex items-center justify-between">
												<span className="flex items-center gap-2 font-semibold text-gray-700">
													<span className="w-3 h-3 rounded-full bg-amber-500" />
													{t.status_diproses}
												</span>
												<span className="font-bold text-gray-900">
													{rekapData.summary.diproses}
												</span>
											</div>
											<div className="flex items-center justify-between">
												<span className="flex items-center gap-2 font-semibold text-gray-700">
													<span className="w-3 h-3 rounded-full bg-emerald-500" />
													{t.status_selesai}
												</span>
												<span className="font-bold text-gray-900">
													{rekapData.summary.selesai}
												</span>
											</div>
										</div>
									</div>
								</div>

								{/* Grafik Stacked Bar per Kategori */}
								<div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm">
									<h3 className="text-sm font-bold text-gray-900 mb-4">
										{t.grafik_per_kategori}
									</h3>
									<div className="space-y-3">
										{rekapData.byKategori.map((row) => {
											const maxKat = Math.max(
												1,
												...rekapData.byKategori.map((r) => r.total)
											);
											return (
												<div key={row.kategori} className="space-y-1">
													<div className="flex justify-between text-xs">
														<span className="font-semibold text-gray-700 truncate pr-2">
															{row.kategori}
														</span>
														<span className="font-bold text-gray-900 shrink-0">
															{row.total}
														</span>
													</div>
													<div className="h-3 bg-gray-100 rounded-full overflow-hidden flex">
														{row.selesai > 0 && (
															<div
																style={{
																	width: `${(row.selesai / maxKat) * 100}%`,
																}}
																className="bg-emerald-500 h-full"
																title={`${t.status_selesai}: ${row.selesai}`}
															/>
														)}
														{row.diproses > 0 && (
															<div
																style={{
																	width: `${(row.diproses / maxKat) * 100}%`,
																}}
																className="bg-amber-500 h-full"
																title={`${t.status_diproses}: ${row.diproses}`}
															/>
														)}
														{row.baru > 0 && (
															<div
																style={{
																	width: `${(row.baru / maxKat) * 100}%`,
																}}
																className="bg-slate-400 h-full"
																title={`${t.status_baru}: ${row.baru}`}
															/>
														)}
													</div>
												</div>
											);
										})}
									</div>
								</div>
							</div>

							{/* Grafik Stacked Bar per OPD */}
							<div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm">
								<h3 className="text-sm font-bold text-gray-900 mb-4">
									{t.grafik_per_opd}
								</h3>
								{rekapData.byInstansi.length === 0 ? (
									<p className="text-xs text-gray-400">{t.aduan_empty}</p>
								) : (
									<div className="space-y-3">
										{rekapData.byInstansi.map((row) => {
											const maxOpd = Math.max(
												1,
												...rekapData.byInstansi.map((r) => r.total)
											);
											return (
												<div key={row.instansi} className="space-y-1">
													<div className="flex justify-between text-xs gap-2">
														<span
															className={`font-semibold truncate ${
																row.isUnassigned ? "text-gray-400 italic" : "text-gray-800"
															}`}
														>
															{row.instansi}
														</span>
														<span className="font-bold text-gray-900 shrink-0">
															{row.selesai}/{row.total} ({row.completionRate}%)
														</span>
													</div>
													<div className="h-3.5 bg-gray-100 rounded-full overflow-hidden flex">
														{row.selesai > 0 && (
															<div
																style={{
																	width: `${(row.selesai / maxOpd) * 100}%`,
																}}
																className="bg-emerald-500 h-full"
															/>
														)}
														{row.diproses > 0 && (
															<div
																style={{
																	width: `${(row.diproses / maxOpd) * 100}%`,
																}}
																className="bg-amber-500 h-full"
															/>
														)}
														{row.baru > 0 && (
															<div
																style={{
																	width: `${(row.baru / maxOpd) * 100}%`,
																}}
																className="bg-slate-400 h-full"
															/>
														)}
													</div>
												</div>
											);
										})}
									</div>
								)}
							</div>

							{/* Tabel Rekap per OPD */}
							<div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm overflow-hidden">
								<h3 className="text-sm font-bold text-gray-900 mb-3">
									{t.tabel_rekap_opd}
								</h3>
								<div className="overflow-x-auto">
									<table className="w-full text-xs text-left">
										<thead>
											<tr className="border-b border-gray-100 text-gray-400 uppercase text-[10px]">
												<th className="py-2.5 pr-3">OPD / Instansi</th>
												<th className="py-2.5 px-2 text-center">{t.status_baru}</th>
												<th className="py-2.5 px-2 text-center">{t.status_diproses}</th>
												<th className="py-2.5 px-2 text-center">{t.status_selesai}</th>
												<th className="py-2.5 px-2 text-center">Total</th>
												<th className="py-2.5 px-2 text-center">%</th>
												<th className="py-2.5 pl-2 text-right">{t.rata_waktu_selesai}</th>
											</tr>
										</thead>
										<tbody className="divide-y divide-gray-50">
											{rekapData.byInstansi.map((row) => (
												<tr key={row.instansi} className="hover:bg-slate-50/70">
													<td
														className={`py-2.5 pr-3 font-semibold ${
															row.isUnassigned ? "text-gray-400 italic" : "text-gray-800"
														}`}
													>
														{row.instansi}
													</td>
													<td className="py-2.5 px-2 text-center text-slate-600 font-semibold">
														{row.baru}
													</td>
													<td className="py-2.5 px-2 text-center text-amber-700 font-semibold">
														{row.diproses}
													</td>
													<td className="py-2.5 px-2 text-center text-emerald-700 font-bold">
														{row.selesai}
													</td>
													<td className="py-2.5 px-2 text-center font-extrabold text-gray-900">
														{row.total}
													</td>
													<td className="py-2.5 px-2 text-center font-bold text-blue-700">
														{row.completionRate}%
													</td>
													<td className="py-2.5 pl-2 text-right text-gray-500">
														{formatAvgHours(row.avgResolutionHours, lang)}
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</div>

							{/* Tabel Rekap per Kategori */}
							<div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-sm overflow-hidden">
								<h3 className="text-sm font-bold text-gray-900 mb-3">
									{t.tabel_rekap_kategori}
								</h3>
								<div className="overflow-x-auto">
									<table className="w-full text-xs text-left">
										<thead>
											<tr className="border-b border-gray-100 text-gray-400 uppercase text-[10px]">
												<th className="py-2.5 pr-3">{t.kategori_aduan}</th>
												<th className="py-2.5 px-2 text-center">{t.status_baru}</th>
												<th className="py-2.5 px-2 text-center">{t.status_diproses}</th>
												<th className="py-2.5 px-2 text-center">{t.status_selesai}</th>
												<th className="py-2.5 px-2 text-center">Total</th>
												<th className="py-2.5 pl-2 text-right">%</th>
											</tr>
										</thead>
										<tbody className="divide-y divide-gray-50">
											{rekapData.byKategori.map((row) => (
												<tr key={row.kategori} className="hover:bg-slate-50/70">
													<td className="py-2.5 pr-3 font-semibold text-gray-800">
														{row.kategori}
													</td>
													<td className="py-2.5 px-2 text-center text-slate-600 font-semibold">
														{row.baru}
													</td>
													<td className="py-2.5 px-2 text-center text-amber-700 font-semibold">
														{row.diproses}
													</td>
													<td className="py-2.5 px-2 text-center text-emerald-700 font-bold">
														{row.selesai}
													</td>
													<td className="py-2.5 px-2 text-center font-extrabold text-gray-900">
														{row.total}
													</td>
													<td className="py-2.5 pl-2 text-right font-bold text-blue-700">
														{row.completionRate}%
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</div>
						</>
					)}
				</div>
			)}

			{/* =========================================
			    MODAL: BUAT ADUAN BARU (PRIVACY BY DEFAULT)
			    ========================================= */}
			{isCreateOpen && (
				<div className="fixed inset-0 z-[6000] flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 animate-in fade-in duration-200">
					<div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-6 max-h-[92vh] overflow-y-auto animate-in slide-in-from-bottom duration-300">
						<div className="flex justify-between items-center mb-4">
							<h3 className="text-xl font-bold text-gray-900">{t.buat_aduan}</h3>
							<button
								onClick={() => setIsCreateOpen(false)}
								className="text-gray-400 hover:text-gray-600"
							>
								<X size={24} />
							</button>
						</div>

						<div className="space-y-4">
							<div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-3 flex items-start gap-2 text-[11px] text-emerald-900 leading-relaxed">
								<ShieldCheck size={16} className="text-emerald-600 shrink-0 mt-0.5" />
								<span>{t.pdp_notice_form}</span>
							</div>

							<div>
								<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-2">
									{t.kategori_aduan}
								</label>
								<div className="grid grid-cols-2 gap-2">
									{ADUAN_CATEGORIES.map((cat) => (
										<button
											key={cat}
											type="button"
											onClick={() => setKategori(cat)}
											className={`px-3 py-2.5 rounded-xl text-xs font-bold border text-left transition-all ${
												kategori === cat
													? "bg-blue-600 text-white border-blue-600 shadow-sm"
													: "bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100"
											}`}
										>
											{cat}
										</button>
									))}
								</div>
							</div>

							<div>
								<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">
									{t.isi_aduan}
								</label>
								<textarea
									value={isi}
									onChange={(e) => setIsi(e.target.value)}
									placeholder={t.isi_aduan_placeholder}
									className="w-full px-4 py-3 border border-gray-200 rounded-2xl focus:ring-2 focus:ring-blue-500 outline-none h-28 resize-none text-sm"
								/>
								{isiPiiCheck.hasPII && (
									<div className="mt-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-start gap-2 text-[11px] text-amber-800">
										<AlertTriangle size={14} className="shrink-0 mt-0.5" />
										<span>
											{t.pdp_pii_warning.replace(
												"{types}",
												isiPiiCheck.types.join(", ")
											)}
										</span>
									</div>
								)}
							</div>

							{/* Privacy by Default: Anonymous Reporting Toggle */}
							<label className="flex items-start gap-3 bg-slate-50 border border-slate-200 rounded-2xl p-3.5 cursor-pointer">
								<input
									type="checkbox"
									checked={isAnonymous}
									onChange={(e) => setIsAnonymous(e.target.checked)}
									className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
								/>
								<div>
									<p className="text-xs font-bold text-gray-800">
										{t.pdp_anon_label}
									</p>
									<p className="text-[11px] text-gray-500 mt-0.5 leading-relaxed">
										{t.pdp_anon_hint}
									</p>
								</div>
							</label>

							<div>
								<div className="flex items-center justify-between mb-1.5">
									<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest">
										{t.foto_aduan}
									</label>
									{(fotoPreview || fotoUrl) && (
										<button
											type="button"
											onClick={() => {
												setFotoPreview("");
												setFotoUrl("");
											}}
											className="text-[11px] font-bold text-red-500 flex items-center gap-1"
										>
											<Trash2 size={12} /> {t.hapus_foto}
										</button>
									)}
								</div>

								{fotoPreview && (
									<div className="relative w-full h-36 border border-gray-200 rounded-2xl overflow-hidden mb-2.5 bg-gray-50">
										<img
											src={fotoPreview}
											alt="Preview"
											className="w-full h-full object-cover"
										/>
										{uploadingFoto && (
											<div className="absolute inset-0 bg-black/40 flex items-center justify-center text-white text-xs font-bold gap-2">
												<Loader2 className="animate-spin" size={18} />
												<span>{t.uploading}</span>
											</div>
										)}
									</div>
								)}

								<div className="grid grid-cols-2 gap-2">
									<button
										type="button"
										disabled={uploadingFoto}
										onClick={() => setIsCreateCameraOpen(true)}
										className="py-3 px-3 rounded-2xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 text-blue-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
									>
										<Camera size={15} />
										<span>{t.ambil_kamera}</span>
									</button>
									<button
										type="button"
										disabled={uploadingFoto}
										onClick={() => fileInputRef.current?.click()}
										className="py-3 px-3 rounded-2xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
									>
										<ImageIcon size={15} />
										<span>{t.pilih_galeri}</span>
									</button>
								</div>

								<input
									ref={fileInputRef}
									type="file"
									accept="image/*"
									onChange={handlePhotoChange}
									className="hidden"
								/>
							</div>

							{/* Titik Lokasi Kejadian (Otomatis dari EXIF Foto / GPS Kamera) */}
							<div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2">
								<div className="flex items-center justify-between gap-2">
									<span className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
										<MapPin size={14} className="text-blue-600" />
										<span>{t.lokasi_aduan_label}</span>
									</span>
									{aduanCoords && (
										<button
											type="button"
											onClick={() => setAduanCoords(null)}
											className="text-[11px] font-bold text-red-500 hover:underline"
										>
											{t.hapus_lokasi}
										</button>
									)}
								</div>

								{detectingLocation ? (
									<div className="flex items-center gap-2 text-xs text-blue-600 font-medium py-1">
										<Loader2 size={14} className="animate-spin" />
										<span>{t.loading} GPS...</span>
									</div>
								) : aduanCoords ? (
									<div className="bg-white border border-blue-100 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
										<div>
											<p className="font-mono font-bold text-gray-800">
												{aduanCoords.latitude.toFixed(6)}, {aduanCoords.longitude.toFixed(6)}
											</p>
											<span className="inline-block mt-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
												{aduanCoords.sumber === "foto"
													? t.sumber_lokasi_foto
													: aduanCoords.sumber === "kamera"
													? t.sumber_lokasi_kamera
													: t.sumber_lokasi_gps}
											</span>
										</div>
										<a
											href={`https://www.google.com/maps?q=${aduanCoords.latitude},${aduanCoords.longitude}`}
											target="_blank"
											rel="noopener noreferrer"
											className="text-blue-600 font-bold hover:underline inline-flex items-center gap-1"
										>
											<ExternalLink size={12} /> Peta
										</a>
									</div>
								) : noExifHint ? (
									<p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-2 leading-relaxed">
										{t.foto_tanpa_gps_hint}
									</p>
								) : null}

								<button
									type="button"
									disabled={detectingLocation}
									onClick={handleManualDeviceGps}
									className="w-full py-2 px-3 rounded-xl border border-gray-200 bg-white hover:bg-gray-100 text-gray-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
								>
									<Navigation size={13} className="text-blue-600" />
									<span>{t.ambil_lokasi_gps}</span>
								</button>
							</div>

							<button
								type="button"
								disabled={
									!isi.trim() || uploadingFoto || createAduanMutation.isPending
								}
								onClick={() => createAduanMutation.mutate()}
								className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white font-bold py-4 rounded-2xl shadow-xl shadow-blue-100 transition-all active:scale-95 flex items-center justify-center gap-2"
							>
								{createAduanMutation.isPending && (
									<Loader2 size={18} className="animate-spin" />
								)}
								<span>{t.kirim_aduan}</span>
							</button>
						</div>
					</div>
				</div>
			)}

			{/* =========================================
			    MODAL ADMIN: TINDAK LANJUT & DISPOSISI OPD
			    ========================================= */}
			{isAdmin && editingAduan && (
				<div className="fixed inset-0 z-[6100] flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 animate-in fade-in duration-200">
					<div className="w-full max-w-lg bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-6 max-h-[92vh] overflow-y-auto">
						<div className="flex justify-between items-center mb-4">
							<div>
								<h3 className="text-lg font-bold text-gray-900">
									{t.tindak_lanjut_admin}
								</h3>
								<p className="text-xs text-gray-400 font-mono">
									#
									{editingAduan.ticketCode ||
										`ADU-${String(editingAduan.id).padStart(4, "0")}`}
								</p>
							</div>
							<button
								onClick={() => setEditingAduan(null)}
								className="text-gray-400 hover:text-gray-600"
							>
								<X size={22} />
							</button>
						</div>

						<div className="space-y-4">
							{/* Status */}
							<div>
								<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-2">
									Status
								</label>
								<div className="grid grid-cols-3 gap-2">
									{(["baru", "diproses", "selesai"] as const).map((st) => (
										<button
											key={st}
											type="button"
											onClick={() => setFollowUpStatus(st)}
											className={`py-2.5 rounded-xl text-xs font-bold border transition-all ${
												followUpStatus === st
													? "bg-blue-600 text-white border-blue-600 shadow-sm"
													: "bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100"
											}`}
										>
											{getStatusLabel(st)}
										</button>
									))}
								</div>
							</div>

							{/* OPD Selector / Manual Input + Kelola OPD */}
							<div>
								<div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
									<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest">
										{t.penanggung_jawab_opd}
									</label>
									<div className="flex items-center gap-2">
										<button
											type="button"
											onClick={() => {
												if (followUpInstansiMode === "select") {
													setFollowUpInstansiMode("manual");
													setFollowUpInstansi("");
												} else {
													setFollowUpInstansiMode("select");
												}
											}}
											className="text-[11px] font-bold text-blue-600 hover:underline"
										>
											{followUpInstansiMode === "select"
												? t.ketik_opd_baru
												: t.pilih_dari_daftar}
										</button>
										<span className="text-gray-300">|</span>
										<button
											type="button"
											onClick={() => setIsOpdManagerOpen(true)}
											className="text-[11px] font-bold text-gray-600 hover:text-blue-600 flex items-center gap-1"
										>
											<Edit3 size={11} />
											<span>{t.kelola_daftar_opd}</span>
										</button>
									</div>
								</div>

								{followUpInstansiMode === "select" ? (
									<select
										value={followUpInstansi}
										onChange={(e) => setFollowUpInstansi(e.target.value)}
										className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:ring-2 focus:ring-blue-500 outline-none"
									>
										<option value="">-- {t.belum_didisposisi} --</option>
										{opdList?.map((opd) => (
											<option key={opd.id} value={opd.nama}>
												{opd.nama}
											</option>
										))}
									</select>
								) : (
									<div className="space-y-1.5">
										<input
											type="text"
											value={followUpInstansi}
											onChange={(e) => setFollowUpInstansi(e.target.value)}
											placeholder={t.opd_baru_placeholder}
											className="w-full px-3.5 py-2.5 rounded-xl border border-blue-300 text-sm bg-blue-50/30 focus:ring-2 focus:ring-blue-500 outline-none"
										/>
										<p className="text-[11px] text-blue-700">{t.opd_auto_save_hint}</p>
									</div>
								)}
							</div>

							{/* Tanggapan Resmi */}
							<div>
								<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-1.5">
									{t.tanggapan_resmi}
								</label>
								<textarea
									value={followUpTanggapan}
									onChange={(e) => setFollowUpTanggapan(e.target.value)}
									placeholder={t.tanggapan_placeholder}
									className="w-full px-3.5 py-3 border border-gray-200 rounded-2xl focus:ring-2 focus:ring-blue-500 outline-none h-24 resize-none text-sm"
								/>
								{tanggapanPiiCheck.hasPII && (
									<div className="mt-1.5 bg-amber-50 border border-amber-200 rounded-xl px-3 py-1.5 flex items-center gap-1.5 text-[11px] text-amber-800">
										<AlertTriangle size={13} className="shrink-0" />
										<span>
											{t.pdp_pii_warning.replace(
												"{types}",
												tanggapanPiiCheck.types.join(", ")
											)}
										</span>
									</div>
								)}
							</div>

							{/* Foto Bukti Penyelesaian (Sesudah) */}
							<div>
								<div className="flex items-center justify-between mb-1.5">
									<label className="block text-xs font-bold text-gray-400 uppercase tracking-widest">
										{t.foto_penyelesaian}
									</label>
									{(followUpFotoPreview || followUpFotoUrl) && (
										<button
											type="button"
											onClick={() => {
												setFollowUpFotoPreview("");
												setFollowUpFotoUrl("");
											}}
											className="text-[11px] font-bold text-red-500 flex items-center gap-1"
										>
											<Trash2 size={12} /> {t.hapus_foto}
										</button>
									)}
								</div>
								{followUpFotoPreview && (
									<div className="relative w-full h-36 border border-gray-200 rounded-2xl overflow-hidden mb-2.5 bg-gray-50">
										<img
											src={followUpFotoPreview}
											alt="Preview Sesudah"
											className="w-full h-full object-cover"
											referrerPolicy="no-referrer"
										/>
										{uploadingFollowUpFoto && (
											<div className="absolute inset-0 bg-black/40 flex items-center justify-center text-white text-xs font-bold gap-2">
												<Loader2 className="animate-spin" size={18} />
												<span>{t.uploading}</span>
											</div>
										)}
									</div>
								)}
								<div className="grid grid-cols-2 gap-2">
									<button
										type="button"
										disabled={uploadingFollowUpFoto}
										onClick={() => setIsFollowUpCameraOpen(true)}
										className="py-2.5 px-3 rounded-2xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100 text-blue-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
									>
										<Camera size={15} />
										<span>{t.ambil_kamera}</span>
									</button>
									<button
										type="button"
										disabled={uploadingFollowUpFoto}
										onClick={() => followUpFileInputRef.current?.click()}
										className="py-2.5 px-3 rounded-2xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
									>
										<ImageIcon size={15} />
										<span>{t.pilih_galeri}</span>
									</button>
								</div>
								<input
									ref={followUpFileInputRef}
									type="file"
									accept="image/*"
									onChange={handleFollowUpPhotoChange}
									className="hidden"
								/>
							</div>

							<button
								type="button"
								disabled={uploadingFollowUpFoto || followUpMutation.isPending}
								onClick={() => followUpMutation.mutate()}
								className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white font-bold py-3.5 rounded-2xl shadow-lg shadow-blue-100 transition-all flex items-center justify-center gap-2"
							>
								{followUpMutation.isPending && (
									<Loader2 size={18} className="animate-spin" />
								)}
								<span>{t.simpan_tindak_lanjut}</span>
							</button>
						</div>
					</div>
				</div>
			)}

			{/* =========================================
			    MODAL ADMIN: KELOLA DAFTAR PILIHAN OPD
			    ========================================= */}
			{isAdmin && isOpdManagerOpen && (
				<div className="fixed inset-0 z-[6200] flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 animate-in fade-in duration-200">
					<div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-6 max-h-[88vh] flex flex-col">
						<div className="flex justify-between items-center mb-4">
							<h3 className="text-lg font-bold text-gray-900">
								{t.kelola_daftar_opd}
							</h3>
							<button
								onClick={() => {
									setIsOpdManagerOpen(false);
									setEditingOpdId(null);
								}}
								className="text-gray-400 hover:text-gray-600"
							>
								<X size={22} />
							</button>
						</div>

						{/* Add OPD */}
						<div className="flex gap-2 mb-4">
							<input
								type="text"
								value={newOpdName}
								onChange={(e) => setNewOpdName(e.target.value)}
								placeholder={t.opd_baru_placeholder}
								className="flex-1 px-3 py-2 border border-gray-200 rounded-xl text-xs focus:ring-2 focus:ring-blue-500 outline-none"
							/>
							<button
								type="button"
								disabled={!newOpdName.trim() || createOpdMutation.isPending}
								onClick={() => createOpdMutation.mutate(newOpdName)}
								className="bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold px-3.5 py-2 rounded-xl flex items-center gap-1"
							>
								<Plus size={14} />
								<span>{t.tambah_opd}</span>
							</button>
						</div>

						{/* Existing OPD List */}
						<div className="flex-1 overflow-y-auto space-y-2 pr-1">
							{opdList?.map((opd) => (
								<div
									key={opd.id}
									className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2"
								>
									{editingOpdId === opd.id ? (
										<>
											<input
												type="text"
												value={editingOpdName}
												onChange={(e) => setEditingOpdName(e.target.value)}
												className="flex-1 bg-white px-2.5 py-1 border border-blue-300 rounded-lg text-xs outline-none"
											/>
											<button
												type="button"
												disabled={!editingOpdName.trim() || updateOpdMutation.isPending}
												onClick={() =>
													updateOpdMutation.mutate({
														id: opd.id,
														nama: editingOpdName,
													})
												}
												className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg"
												title="Simpan"
											>
												<Check size={14} />
											</button>
											<button
												type="button"
												onClick={() => setEditingOpdId(null)}
												className="p-1.5 text-gray-400 hover:bg-gray-200 rounded-lg"
											>
												<X size={14} />
											</button>
										</>
									) : (
										<>
											<span className="text-xs font-semibold text-gray-800 truncate">
												{opd.nama}
											</span>
											<div className="flex items-center gap-1 shrink-0">
												<button
													type="button"
													onClick={() => {
														setEditingOpdId(opd.id);
														setEditingOpdName(opd.nama);
													}}
													className="p-1.5 text-gray-400 hover:text-blue-600 rounded-lg hover:bg-blue-50"
													title={t.ubah_nama_opd}
												>
													<Edit3 size={13} />
												</button>
												<button
													type="button"
													onClick={() => {
														if (confirm(t.hapus_opd_confirm)) {
															deleteOpdMutation.mutate(opd.id);
														}
													}}
													className="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50"
													title={t.delete}
												>
													<Trash2 size={13} />
												</button>
											</div>
										</>
									)}
								</div>
							))}
						</div>
					</div>
				</div>
			)}

			{/* Camera Modals */}
			<CameraModal
				isOpen={isCreateCameraOpen}
				onClose={() => setIsCreateCameraOpen(false)}
				onCapture={(file) => processAduanFile(file, "camera")}
				title={t.foto_aduan}
			/>
			<CameraModal
				isOpen={isFollowUpCameraOpen}
				onClose={() => setIsFollowUpCameraOpen(false)}
				onCapture={(file) => processFollowUpFile(file)}
				title={t.foto_penyelesaian}
			/>

			{/* Photo Lightbox */}
			{lightboxUrl && (
				<div
					onClick={() => setLightboxUrl(null)}
					className="fixed inset-0 z-[9999] bg-black/90 flex items-center justify-center p-4"
				>
					<button
						onClick={() => setLightboxUrl(null)}
						className="absolute top-5 right-5 bg-white/10 hover:bg-white/20 text-white p-2 rounded-full"
					>
						<X size={24} />
					</button>
					<img
						src={lightboxUrl}
						alt="Foto Aduan"
						className="max-w-full max-h-[85vh] object-contain rounded-xl"
						referrerPolicy="no-referrer"
					/>
				</div>
			)}
		</div>
	);
}
