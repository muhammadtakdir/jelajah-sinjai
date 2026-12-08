// src/lib/exifGps.ts

export interface GpsCoordinates {
	latitude: number;
	longitude: number;
}

function readAscii(view: DataView, start: number, len: number): string {
	if (start < 0 || start + len > view.byteLength) return "";
	let out = "";
	for (let i = 0; i < len; i++) {
		out += String.fromCharCode(view.getUint8(start + i));
	}
	return out;
}

function isValidCoordinates(lat: number, lng: number): boolean {
	return (
		Number.isFinite(lat) &&
		Number.isFinite(lng) &&
		lat >= -90 &&
		lat <= 90 &&
		lng >= -180 &&
		lng <= 180 &&
		!(lat === 0 && lng === 0)
	);
}

function readTiffValueOffset(
	view: DataView,
	tiffStart: number,
	entryOffset: number,
	littleEndian: boolean,
	byteCount: number
): number | null {
	if (byteCount <= 4) {
		return entryOffset + 8;
	}
	if (entryOffset + 12 > view.byteLength) return null;
	const relOffset = view.getUint32(entryOffset + 8, littleEndian);
	const abs = tiffStart + relOffset;
	if (abs < tiffStart || abs + byteCount > view.byteLength) return null;
	return abs;
}

function readRationalTriplet(
	view: DataView,
	offset: number,
	type: number,
	count: number,
	littleEndian: boolean
): number | null {
	if (count < 3 || (type !== 5 && type !== 10)) return null;
	if (offset < 0 || offset + 24 > view.byteLength) return null;

	const values: number[] = [];
	for (let i = 0; i < 3; i++) {
		const pos = offset + i * 8;
		const num =
			type === 10
				? view.getInt32(pos, littleEndian)
				: view.getUint32(pos, littleEndian);
		const den =
			type === 10
				? view.getInt32(pos + 4, littleEndian)
				: view.getUint32(pos + 4, littleEndian);
		if (!den) return null;
		values.push(num / den);
	}
	const deg = values[0] + values[1] / 60 + values[2] / 3600;
	return Number.isFinite(deg) ? deg : null;
}

function parseTiffForGps(view: DataView, tiffStart: number, blockEnd: number): GpsCoordinates | null {
	if (tiffStart < 0 || tiffStart + 8 > blockEnd || blockEnd > view.byteLength) {
		return null;
	}

	const byteOrder = view.getUint16(tiffStart, false);
	let littleEndian: boolean;
	if (byteOrder === 0x4949) littleEndian = true;
	else if (byteOrder === 0x4d4d) littleEndian = false;
	else return null;

	if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return null;
	const ifd0Rel = view.getUint32(tiffStart + 4, littleEndian);
	const ifd0Start = tiffStart + ifd0Rel;
	if (ifd0Start + 2 > blockEnd) return null;

	const entryCount = view.getUint16(ifd0Start, littleEndian);
	let gpsIfdRel: number | null = null;

	for (let i = 0; i < entryCount; i++) {
		const entryOffset = ifd0Start + 2 + i * 12;
		if (entryOffset + 12 > blockEnd) break;
		const tag = view.getUint16(entryOffset, littleEndian);
		if (tag === 0x8825) {
			gpsIfdRel = view.getUint32(entryOffset + 8, littleEndian);
			break;
		}
	}

	if (gpsIfdRel === null) return null;
	const gpsIfdStart = tiffStart + gpsIfdRel;
	if (gpsIfdStart + 2 > blockEnd) return null;

	const gpsCount = view.getUint16(gpsIfdStart, littleEndian);
	let latRef = "N";
	let lngRef = "E";
	let latVal: number | null = null;
	let lngVal: number | null = null;

	for (let i = 0; i < gpsCount; i++) {
		const entryOffset = gpsIfdStart + 2 + i * 12;
		if (entryOffset + 12 > blockEnd) break;

		const tag = view.getUint16(entryOffset, littleEndian);
		const type = view.getUint16(entryOffset + 2, littleEndian);
		const count = view.getUint32(entryOffset + 4, littleEndian);

		if (tag === 0x0001 || tag === 0x0003) {
			const valPos = readTiffValueOffset(view, tiffStart, entryOffset, littleEndian, count);
			if (valPos !== null && valPos < blockEnd) {
				const ch = String.fromCharCode(view.getUint8(valPos)).toUpperCase();
				if (tag === 0x0001 && (ch === "N" || ch === "S")) latRef = ch;
				if (tag === 0x0003 && (ch === "E" || ch === "W")) lngRef = ch;
			}
		} else if (tag === 0x0002 || tag === 0x0004) {
			const byteLen = count * 8;
			const valPos = readTiffValueOffset(view, tiffStart, entryOffset, littleEndian, byteLen);
			if (valPos !== null && valPos + byteLen <= blockEnd) {
				const deg = readRationalTriplet(view, valPos, type, count, littleEndian);
				if (deg !== null) {
					if (tag === 0x0002) latVal = deg;
					if (tag === 0x0004) lngVal = deg;
				}
			}
		}
	}

	if (latVal === null || lngVal === null) return null;
	const latitude = Number((latRef === "S" ? -Math.abs(latVal) : Math.abs(latVal)).toFixed(6));
	const longitude = Number((lngRef === "W" ? -Math.abs(lngVal) : Math.abs(lngVal)).toFixed(6));

	return isValidCoordinates(latitude, longitude) ? { latitude, longitude } : null;
}

export function extractExifGpsFromArrayBuffer(buffer: ArrayBuffer): GpsCoordinates | null {
	try {
		if (!buffer || buffer.byteLength < 12) return null;
		const view = new DataView(buffer);

		// 1. JPEG
		if (view.getUint16(0, false) === 0xffd8) {
			let pos = 2;
			while (pos + 2 <= view.byteLength) {
				if (view.getUint8(pos) !== 0xff) break;
				while (pos < view.byteLength && view.getUint8(pos) === 0xff) pos++;
				if (pos >= view.byteLength) break;
				const marker = view.getUint8(pos);
				pos++;

				if (marker === 0xd9 || marker === 0xda) break;
				if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
				if (pos + 2 > view.byteLength) break;

				const segLen = view.getUint16(pos, false);
				if (segLen < 2 || pos + segLen > view.byteLength) break;

				if (marker === 0xe1 && segLen >= 16) {
					const header = readAscii(view, pos + 2, 6);
					if (header === "Exif\0\0") {
						const coords = parseTiffForGps(view, pos + 8, pos + segLen);
						if (coords) return coords;
					}
				}
				pos += segLen;
			}
		}

		// 2. PNG
		if (
			view.byteLength >= 24 &&
			view.getUint32(0, false) === 0x89504e47 &&
			view.getUint32(4, false) === 0x0d0a1a0a
		) {
			let pos = 8;
			while (pos + 12 <= view.byteLength) {
				const len = view.getUint32(pos, false);
				const type = readAscii(view, pos + 4, 4);
				const dataStart = pos + 8;
				const dataEnd = dataStart + len;
				if (dataEnd + 4 > view.byteLength) break;

				if (type === "eXIf" && len >= 8) {
					const hasPrefix = readAscii(view, dataStart, 6) === "Exif\0\0";
					const coords = parseTiffForGps(view, hasPrefix ? dataStart + 6 : dataStart, dataEnd);
					if (coords) return coords;
				}
				if (type === "IEND") break;
				pos = dataEnd + 4;
			}
		}

		// 3. WEBP
		if (readAscii(view, 0, 4) === "RIFF" && readAscii(view, 8, 4) === "WEBP") {
			let pos = 12;
			while (pos + 8 <= view.byteLength) {
				const fourCC = readAscii(view, pos, 4);
				const chunkSize = view.getUint32(pos + 4, true);
				const dataStart = pos + 8;
				const dataEnd = dataStart + chunkSize;
				const paddedEnd = dataEnd + (chunkSize % 2);
				if (paddedEnd > view.byteLength) break;

				if (fourCC === "EXIF" && chunkSize >= 8) {
					const hasPrefix = readAscii(view, dataStart, 6) === "Exif\0\0";
					const coords = parseTiffForGps(view, hasPrefix ? dataStart + 6 : dataStart, dataEnd);
					if (coords) return coords;
				}
				pos = paddedEnd;
			}
		}

		return null;
	} catch {
		return null;
	}
}

export async function extractExifGps(file: File): Promise<GpsCoordinates | null> {
	try {
		const buf = await file.arrayBuffer();
		return extractExifGpsFromArrayBuffer(buf);
	} catch {
		return null;
	}
}

export function getCurrentDeviceGps(timeoutMs = 10000): Promise<GpsCoordinates | null> {
	return new Promise((resolve) => {
		if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
			resolve(null);
			return;
		}
		navigator.geolocation.getCurrentPosition(
			(pos) => {
				const lat = Number(pos.coords.latitude.toFixed(6));
				const lng = Number(pos.coords.longitude.toFixed(6));
				resolve(isValidCoordinates(lat, lng) ? { latitude: lat, longitude: lng } : null);
			},
			() => resolve(null),
			{
				enableHighAccuracy: true,
				timeout: timeoutMs,
				maximumAge: 30000,
			}
		);
	});
}
