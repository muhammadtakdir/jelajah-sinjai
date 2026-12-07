"use client";

import { useState } from "react";
import { MapPin } from "lucide-react";
import { sanitizeImageUrl } from "@/lib/moderation";

interface LocationImageProps {
	src?: string;
	alt: string;
	className?: string;
}

export default function LocationImage({ src, alt, className }: LocationImageProps) {
	const [error, setError] = useState(false);

	const finalSrc = sanitizeImageUrl(src);

	if (!finalSrc || error) {
		return (
			<div className={`flex flex-col items-center justify-center bg-gray-200 text-gray-400 ${className}`}>
				<MapPin size={24} className="mb-1" />
				<span className="text-[10px]">No Image</span>
			</div>
		);
	}

	return (
		<img 
			src={finalSrc} 
			alt={alt} 
			className={className} 
			loading="lazy"
			referrerPolicy="no-referrer"
			onError={() => {
				console.error("Failed to load image:", finalSrc);
				setError(true);
			}}
		/>
	);
}
