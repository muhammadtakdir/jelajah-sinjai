import { SuiGrpcClient } from "@mysten/sui/grpc";
import { isValidSuiAddress } from "@mysten/sui/utils";
import { sanitizeImageUrl } from "@/lib/moderation";

export const SUI_NETWORK =
	process.env.NEXT_PUBLIC_SUI_NETWORK === "mainnet" ? "mainnet" : "testnet";

export const SUI_GRPC_URL =
	SUI_NETWORK === "mainnet"
		? process.env.NEXT_PUBLIC_SUI_MAINNET_URL || "https://fullnode.mainnet.sui.io:443"
		: process.env.NEXT_PUBLIC_SUI_TESTNET_URL || "https://fullnode.testnet.sui.io:443";

export const suiGrpcClient = new SuiGrpcClient({
	network: SUI_NETWORK,
	baseUrl: SUI_GRPC_URL,
});

export async function fetchSuiBalanceGrpc(owner: string): Promise<string> {
	if (!owner || !isValidSuiAddress(owner)) return "0.00";
	const { balance } = await suiGrpcClient.getBalance({ owner });
	return (Number(balance.balance || 0) / 1_000_000_000).toFixed(2);
}

export async function fetchUserAssetsGrpc(owner: string): Promise<{
	tokens: Array<{ coinType: string; balance: string }>;
	nfts: Array<any>;
}> {
	if (!owner || !isValidSuiAddress(owner)) return { tokens: [], nfts: [] };

	const [balancesRes, objectsRes] = await Promise.all([
		suiGrpcClient.listBalances({ owner }),
		suiGrpcClient.listOwnedObjects({ owner, include: { json: true } }),
	]);

	const tokens = (balancesRes.balances || [])
		.filter((b) => BigInt(b.balance || "0") > BigInt(0))
		.map((b) => ({
			coinType: b.coinType,
			balance: b.balance,
		}));

	const nfts = (objectsRes.objects || [])
		.filter((obj) => !/^0x0*2::coin::Coin\b/.test(obj.type))
		.map((obj) => {
			const rawJson =
				obj.json && typeof obj.json === "object"
					? (obj.json as Record<string, unknown>)
					: {};
			const normalizedFields = {
				...rawJson,
				level: rawJson.level !== undefined ? Number(rawJson.level) : 0,
				stamp_count: rawJson.stamp_count !== undefined ? Number(rawJson.stamp_count) : 0,
			};
			const displayName =
				(typeof rawJson.name === "string" && rawJson.name) ||
				(obj.type.endsWith("::passport::Passport")
					? (typeof rawJson.description === "string" && rawJson.description) ||
					  "Paspor Jelajah Sinjai"
					: obj.type.split("::").pop()) ||
				"Unnamed NFT";
			const rawImageUrl =
				(typeof rawJson.image_url === "string" && rawJson.image_url) ||
				(typeof rawJson.img_url === "string" && rawJson.img_url) ||
				(typeof rawJson.url === "string" && rawJson.url) ||
				undefined;
			const displayImageUrl = sanitizeImageUrl(rawImageUrl) || undefined;

			return {
				data: {
					objectId: obj.objectId,
					type: obj.type,
					version: obj.version,
					digest: obj.digest,
					content: {
						fields: normalizedFields,
					},
					display: {
						data: {
							name: displayName,
							...(displayImageUrl ? { image_url: displayImageUrl } : {}),
						},
					},
				},
			};
		});

	return { tokens, nfts };
}
