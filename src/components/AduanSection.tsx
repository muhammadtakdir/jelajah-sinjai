"use client";

import { useRef, useState } from "react";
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
	Image as ImageIcon,
} from "lucide-react";
import { API_ENDPOINTS } from "@/lib/api";
import { ADUAN_CATEGORIES, Aduan } from "@/lib/types";
import { useGoogleUser } from "@/hooks/useGoogleUser";
import { useAdmin } from "@/hooks/useAdmin";
import { useLanguage } from "@/lib/LanguageContext";
import { sanitizeImageUrl, validateContent, validateImageFile } from "@/lib/moderation";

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
	baru: "bg-slate-100 text-slate-700",
	diproses: "bg-amber-100 text-amber-800",
	selesai: "bg-emerald-100 text-emerald-800",
};

export default function AduanSection() {
	const { t, lang } = useLanguage();
	const { user, isAuthenticated, login } = useGoogleUser();
	const { isAdmin } = useAdmin();
	const queryClient = useQueryClient();

	const [selectedCategory, setSelectedCategory] = useState<string>("Semua");
	const [isCreateOpen, setIsCreateOpen] = useState(false);
	const [kategori, setKategori] = useState<string>(ADUAN_CATEGORIES[0]);
	const [isi, setIsi] = useState("");
	const [fotoUrl, setFotoUrl] = useState("");
	const [fotoPreview, setFotoPreview] = useState("");
	const [uploadingFoto, setUploadingFoto] = useState(false);
	const [commentInputs, setCommentInputs] = useState<Record<number, string>>({});
	const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);

	const { data: aduanList, isLoading } = useQuery<Aduan[]>({
		queryKey: ["aduan", selectedCategory],
		queryFn: async () => {
			const params =
				selectedCategory !== "Semua"
					? `?${new URLSearchParams({ kategori: selectedCategory }).toString()}`
					: "";
			const res = await fetch(`${API_ENDPOINTS.ADUAN}${params}`);
			if (!res.ok) throw new Error("Failed to fetch aduan");
			return res.json();
		},
	});

	const createAduanMutation = useMutation({
		mutationFn: async () => {
			if (!user?.jwt) throw new Error(t.aduan_login_create);
			const check = validateContent(isi);
			if (!check.valid) throw new Error(check.reason);

			const res = await fetch(API_ENDPOINTS.ADUAN, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${user.jwt}`,
				},
				body: JSON.stringify({
					kategori,
					isi: isi.trim(),
					foto: fotoUrl || null,
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || t.aduan_error);
			return data;
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["aduan"] });
			setIsi("");
			setFotoUrl("");
			setFotoPreview("");
			setKategori(ADUAN_CATEGORIES[0]);
			setIsCreateOpen(false);
			alert(t.aduan_success);
		},
		onError: (err: any) => {
			alert(err?.message || t.aduan_error);
		},
	});

	const commentMutation = useMutation({
		mutationFn: async ({ aduanId, text }: { aduanId: number; text: string }) => {
			if (!user?.jwt) throw new Error(t.aduan_login_comment);
			const check = validateContent(text);
			if (!check.valid) throw new Error(check.reason);

			const res = await fetch(API_ENDPOINTS.ADUAN_COMMENT(aduanId), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${user.jwt}`,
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

	const updateStatusMutation = useMutation({
		mutationFn: async ({ aduanId, status }: { aduanId: number; status: string }) => {
			if (!user?.jwt) throw new Error("Unauthorized");
			const res = await fetch(API_ENDPOINTS.ADUAN_STATUS(aduanId), {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${user.jwt}`,
				},
				body: JSON.stringify({ status }),
			});
			if (!res.ok) throw new Error(t.gagal_admin_aksi);
			return res.json();
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["aduan"] });
		},
		onError: (err: any) => {
			alert(err?.message || t.gagal_admin_aksi);
		},
	});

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
			const res = await fetch(url, {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${user.jwt}`,
				},
				body: JSON.stringify({ isHidden: true }),
			});
			if (!res.ok) throw new Error(t.gagal_moderasi);
			return res.json();
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["aduan"] });
			alert(t.konten_dimoderasi);
		},
		onError: (err: any) => {
			alert(err?.message || t.gagal_moderasi);
		},
	});

	const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;

		const fileCheck = validateImageFile(file);
		if (!fileCheck.valid) {
			alert(fileCheck.reason);
			return;
		}
		if (!user?.jwt) {
			alert(t.aduan_login_create);
			return;
		}

		setUploadingFoto(true);
		const reader = new FileReader();
		reader.onloadend = () => setFotoPreview(reader.result as string);
		reader.readAsDataURL(file);

		const uploadData = new FormData();
		uploadData.append("foto", file);

		try {
			const res = await fetch(API_ENDPOINTS.UPLOAD, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${user.jwt}`,
				},
				body: uploadData,
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Upload failed");
			setFotoUrl(data.url);
		} catch (err: any) {
			console.error("Upload photo error:", err);
			alert(err?.message || "Gagal mengunggah foto.");
			setFotoPreview("");
			setFotoUrl("");
		} finally {
			setUploadingFoto(false);
		}
	};

	const openCreateModal = () => {
		if (!isAuthenticated) {
			alert(t.aduan_login_create);
			return;
		}
		setIsCreateOpen(true);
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

	return (
		<div className="max-w-3xl mx-auto pb-28 animate-in fade-in duration-300">
			{/* Header */}
			<div className="bg-white rounded-3xl p-6 shadow-sm border border-gray-100 mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
				<div className="flex items-start gap-3">
					<div className="bg-rose-50 text-rose-600 p-3 rounded-2xl shrink-0">
						<Megaphone size={24} />
					</div>
					<div>
						<h1 className="text-2xl font-bold text-gray-900">{t.aduan_title}</h1>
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

			{/* Aduan List */}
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
						const resolvedPhoto = resolveUploadUrl(aduan.foto);
						const categoryStyle =
							CATEGORY_BADGE_STYLE[aduan.kategori] ||
							"bg-gray-50 text-gray-700 border-gray-200";
						const statusStyle =
							STATUS_BADGE_STYLE[aduan.status] || STATUS_BADGE_STYLE.baru;
						const commentValue = commentInputs[aduan.id] || "";

						return (
							<div
								key={aduan.id}
								className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden"
							>
								<div className="p-5 sm:p-6">
									{/* Card Top Badges */}
									<div className="flex flex-wrap items-center justify-between gap-2 mb-3">
										<span
											className={`text-[11px] font-bold px-3 py-1 rounded-full border ${categoryStyle}`}
										>
											{aduan.kategori}
										</span>
										<div className="flex items-center gap-2">
											{isAdmin ? (
												<>
													<select
														value={aduan.status || "baru"}
														onChange={(e) =>
															updateStatusMutation.mutate({
																aduanId: aduan.id,
																status: e.target.value,
															})
														}
														className={`text-[11px] font-bold px-2.5 py-1 rounded-full border border-gray-200 outline-none ${statusStyle}`}
													>
														<option value="baru">{t.status_baru}</option>
														<option value="diproses">{t.status_diproses}</option>
														<option value="selesai">{t.status_selesai}</option>
													</select>
													<button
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
											) : (
												<span
													className={`text-[11px] font-bold px-3 py-1 rounded-full ${statusStyle}`}
												>
													{getStatusLabel(aduan.status)}
												</span>
											)}
										</div>
									</div>

									{/* Reporter & Date */}
									<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 mb-3">
										<span className="font-bold text-gray-800">
											{aduan.user?.nama || "Warga Sinjai"}
										</span>
										<span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
											<Calendar size={12} />
											{formatDateTime(aduan.createdAt)}
										</span>
									</div>

									{/* Content */}
									<p className="text-sm text-gray-700 leading-relaxed whitespace-pre-line mb-4">
										{aduan.isi}
									</p>

									{/* Photo */}
									{resolvedPhoto && (
										<div
											onClick={() => setLightboxUrl(resolvedPhoto)}
											className="rounded-2xl overflow-hidden border border-gray-100 bg-gray-50 max-h-80 cursor-pointer group"
										>
											<img
												src={resolvedPhoto}
												alt={aduan.kategori}
												className="w-full max-h-80 object-cover group-hover:scale-[1.01] transition-transform"
												loading="lazy"
												referrerPolicy="no-referrer"
											/>
										</div>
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
										<div className="flex gap-2 pt-1">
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

			{/* Create Aduan Modal */}
			{isCreateOpen && (
				<div className="fixed inset-0 z-[6000] flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4 animate-in fade-in duration-200">
					<div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-6 max-h-[92vh] overflow-y-auto animate-in slide-in-from-bottom duration-300">
						<div className="flex justify-between items-center mb-5">
							<h3 className="text-xl font-bold text-gray-900">{t.buat_aduan}</h3>
							<button
								onClick={() => setIsCreateOpen(false)}
								className="text-gray-400 hover:text-gray-600"
							>
								<X size={24} />
							</button>
						</div>

						<div className="space-y-4">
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
							</div>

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
								<div
									onClick={() => fileInputRef.current?.click()}
									className="relative w-full h-40 border-2 border-dashed border-gray-200 rounded-2xl flex flex-col items-center justify-center cursor-pointer hover:bg-gray-50 transition-all overflow-hidden"
								>
									{fotoPreview ? (
										<img
											src={fotoPreview}
											alt="Preview"
											className="w-full h-full object-cover"
										/>
									) : (
										<>
											{uploadingFoto ? (
												<Loader2 className="animate-spin text-blue-600 mb-2" />
											) : (
												<Camera className="text-gray-400 mb-2" size={28} />
											)}
											<p className="text-xs text-gray-500 font-medium">
												{uploadingFoto ? t.uploading : t.choose_photo}
											</p>
										</>
									)}
								</div>
								<input
									ref={fileInputRef}
									type="file"
									accept="image/*"
									onChange={handlePhotoChange}
									className="hidden"
								/>
							</div>

							<button
								type="button"
								disabled={
									!isi.trim() || uploadingFoto || createAduanMutation.isPending
								}
								onClick={() => createAduanMutation.mutate()}
								className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white font-bold py-4 rounded-2xl shadow-xl shadow-blue-100 transition-all active:scale-95 flex items-center justify-center gap-2"
							>
								{createAduanMutation.isPending ? (
									<Loader2 size={18} className="animate-spin" />
								) : (
									<ImageIcon size={18} className="hidden" />
								)}
								<span>{t.kirim_aduan}</span>
							</button>
						</div>
					</div>
				</div>
			)}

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
