"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check, RefreshCw, RotateCcw, Smartphone, X, Loader2 } from "lucide-react";
import { useLanguage } from "@/lib/LanguageContext";

interface CameraModalProps {
	isOpen: boolean;
	onClose: () => void;
	onCapture: (file: File, source: "camera") => void;
	title?: string;
}

export default function CameraModal({ isOpen, onClose, onCapture, title }: CameraModalProps) {
	const { t } = useLanguage();
	const videoRef = useRef<HTMLVideoElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const nativeCaptureRef = useRef<HTMLInputElement>(null);
	const streamRef = useRef<MediaStream | null>(null);

	const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
	const [isStarting, setIsStarting] = useState(false);
	const [cameraError, setCameraError] = useState<string>("");
	const [capturedFile, setCapturedFile] = useState<File | null>(null);
	const [capturedPreview, setCapturedPreview] = useState<string>("");

	const stopStream = () => {
		if (streamRef.current) {
			streamRef.current.getTracks().forEach((track) => track.stop());
			streamRef.current = null;
		}
		if (videoRef.current) {
			videoRef.current.srcObject = null;
		}
	};

	const clearCapturedPreview = () => {
		if (capturedPreview) {
			URL.revokeObjectURL(capturedPreview);
		}
		setCapturedPreview("");
		setCapturedFile(null);
	};

	const startCamera = async (mode: "environment" | "user") => {
		stopStream();
		setCameraError("");
		setIsStarting(true);

		if (
			typeof navigator === "undefined" ||
			!navigator.mediaDevices ||
			typeof navigator.mediaDevices.getUserMedia !== "function"
		) {
			setCameraError("Browser tidak mendukung akses kamera langsung.");
			setIsStarting(false);
			return;
		}

		try {
			let stream: MediaStream;
			try {
				stream = await navigator.mediaDevices.getUserMedia({
					video: {
						facingMode: { ideal: mode },
						width: { ideal: 1600 },
						height: { ideal: 1200 },
					},
					audio: false,
				});
			} catch {
				stream = await navigator.mediaDevices.getUserMedia({
					video: true,
					audio: false,
				});
			}

			streamRef.current = stream;
			if (videoRef.current) {
				videoRef.current.srcObject = stream;
				await videoRef.current.play().catch(() => {});
			}
		} catch (err: any) {
			setCameraError(
				err?.name === "NotAllowedError"
					? "Izin kamera ditolak. Aktifkan izin kamera atau gunakan Kamera Bawaan Perangkat."
					: "Kamera tidak tersedia. Gunakan Kamera Bawaan Perangkat atau pilih dari Galeri."
			);
		} finally {
			setIsStarting(false);
		}
	};

	useEffect(() => {
		if (!isOpen) {
			stopStream();
			clearCapturedPreview();
			setCameraError("");
			return;
		}

		if (!capturedPreview) {
			startCamera(facingMode);
		}

		return () => {
			stopStream();
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isOpen, facingMode]);

	if (!isOpen) return null;

	const handleSnap = () => {
		const video = videoRef.current;
		const canvas = canvasRef.current;
		if (!video || !canvas || !video.videoWidth || !video.videoHeight) return;

		canvas.width = video.videoWidth;
		canvas.height = video.videoHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
		canvas.toBlob(
			(blob) => {
				if (!blob) return;
				const file = new File([blob], `kamera-${Date.now()}.jpg`, {
					type: "image/jpeg",
				});
				const previewUrl = URL.createObjectURL(blob);
				stopStream();
				setCapturedFile(file);
				setCapturedPreview(previewUrl);
			},
			"image/jpeg",
			0.9
		);
	};

	const handleRetake = () => {
		clearCapturedPreview();
		startCamera(facingMode);
	};

	const handleConfirm = () => {
		if (!capturedFile) return;
		const fileToSend = capturedFile;
		clearCapturedPreview();
		stopStream();
		onCapture(fileToSend, "camera");
		onClose();
	};

	const handleNativeCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		stopStream();
		clearCapturedPreview();
		onCapture(file, "camera");
		onClose();
	};

	const handleClose = () => {
		stopStream();
		clearCapturedPreview();
		onClose();
	};

	return (
		<div className="fixed inset-0 z-[9500] flex items-center justify-center bg-black/90 p-3 sm:p-4 animate-in fade-in duration-200">
			<div className="w-full max-w-md bg-slate-900 text-white rounded-3xl overflow-hidden shadow-2xl border border-white/10">
				{/* Header */}
				<div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
					<div className="flex items-center gap-2">
						<Camera size={18} className="text-blue-400" />
						<h3 className="text-sm font-bold">{title || t.ambil_kamera}</h3>
					</div>
					<button
						type="button"
						onClick={handleClose}
						className="p-1.5 rounded-full hover:bg-white/10 text-gray-300"
					>
						<X size={20} />
					</button>
				</div>

				{/* Viewfinder or Captured Preview */}
				<div className="relative bg-black aspect-[4/3] w-full flex items-center justify-center overflow-hidden">
					{capturedPreview ? (
						<img
							src={capturedPreview}
							alt="Captured preview"
							className="w-full h-full object-contain"
						/>
					) : cameraError ? (
						<div className="p-6 text-center space-y-3">
							<Camera size={36} className="mx-auto text-gray-500" />
							<p className="text-xs text-gray-300 leading-relaxed">{cameraError}</p>
							<button
								type="button"
								onClick={() => nativeCaptureRef.current?.click()}
								className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl inline-flex items-center gap-2"
							>
								<Smartphone size={15} />
								<span>{t.kamera_bawaan_hp}</span>
							</button>
						</div>
					) : (
						<>
							<video
								ref={videoRef}
								autoPlay
								playsInline
								muted
								className="w-full h-full object-cover"
							/>
							{isStarting && (
								<div className="absolute inset-0 flex items-center justify-center bg-black/50">
									<Loader2 size={28} className="animate-spin text-blue-400" />
								</div>
							)}
						</>
					)}
					<canvas ref={canvasRef} className="hidden" />
				</div>

				{/* Controls */}
				<div className="p-4 space-y-3 bg-slate-900">
					{capturedPreview ? (
						<div className="grid grid-cols-2 gap-3">
							<button
								type="button"
								onClick={handleRetake}
								className="py-3 rounded-2xl bg-white/10 hover:bg-white/20 text-xs font-bold flex items-center justify-center gap-2"
							>
								<RotateCcw size={15} />
								<span>{t.ulangi_foto}</span>
							</button>
							<button
								type="button"
								onClick={handleConfirm}
								className="py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold flex items-center justify-center gap-2"
							>
								<Check size={15} />
								<span>{t.gunakan_foto}</span>
							</button>
						</div>
					) : (
						<div className="flex items-center justify-between gap-2">
							<button
								type="button"
								onClick={() =>
									setFacingMode((prev) =>
										prev === "environment" ? "user" : "environment"
									)
								}
								className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold flex items-center gap-1.5"
								title={t.ganti_kamera}
							>
								<RefreshCw size={14} />
								<span className="hidden sm:inline">{t.ganti_kamera}</span>
							</button>

							<button
								type="button"
								disabled={isStarting || Boolean(cameraError)}
								onClick={handleSnap}
								className="px-6 py-3 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-sm font-bold flex items-center gap-2 shadow-lg"
							>
								<Camera size={18} />
								<span>{t.ambil_kamera}</span>
							</button>

							<button
								type="button"
								onClick={() => nativeCaptureRef.current?.click()}
								className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold flex items-center gap-1.5"
								title={t.kamera_bawaan_hp}
							>
								<Smartphone size={14} />
								<span className="hidden sm:inline">HP</span>
							</button>
						</div>
					)}

					<input
						ref={nativeCaptureRef}
						type="file"
						accept="image/*"
						capture="environment"
						onChange={handleNativeCapture}
						className="hidden"
					/>
				</div>
			</div>
		</div>
	);
}
