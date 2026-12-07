"use client";

import { useState, useEffect, createContext, useContext, ReactNode } from "react";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import {
	Web3Auth,
	WEB3AUTH_NETWORK,
	WALLET_CONNECTORS,
	UX_MODE,
	type Connection,
} from "@web3auth/modal";
import { API_ENDPOINTS } from "@/lib/api";

interface GoogleUser {
	sub: string;
	email: string;
	name: string;
	picture: string;
	suiAddress: string;
	jwt: string;
	passportObjectId?: string;
}

interface GoogleAuthContextType {
	user: GoogleUser | null;
	walletKeypair?: Ed25519Keypair;
	login: () => Promise<void>;
	logout: () => void;
	isAuthenticated: boolean;
	isInitializing: boolean;
}

const GoogleAuthContext = createContext<GoogleAuthContextType | undefined>(undefined);

// Helper to convert hex string to Uint8Array
const hexToUint8Array = (hex: string) => {
	const cleanHex = hex.replace(/^0x/, "");
	const match = cleanHex.match(/.{1,2}/g);
	if (!match) return new Uint8Array();
	return new Uint8Array(match.map((byte) => parseInt(byte, 16)));
};

export function GoogleAuthProvider({ children }: { children: ReactNode }) {
	const [user, setUser] = useState<GoogleUser | null>(null);
	const [walletKeypair, setWalletKeypair] = useState<Ed25519Keypair | undefined>(undefined);
	const [web3auth, setWeb3auth] = useState<Web3Auth | null>(null);
	const [isInitializing, setIsInitializing] = useState(true);

	// Initialize Web3Auth on mount
	useEffect(() => {
		const init = async () => {
			try {
				const clientId = process.env.NEXT_PUBLIC_WEB3AUTH_CLIENT_ID || "";

				const w3a = new Web3Auth({
					clientId,
					web3AuthNetwork: WEB3AUTH_NETWORK.SAPPHIRE_DEVNET,
					uiConfig: {
						appName: "Jelajah Sinjai",
						theme: { primary: "#2563eb" },
						logoLight: "https://web3auth.io/images/w3a-L-Favicon-1.svg",
						logoDark: "https://web3auth.io/images/w3a-D-Favicon-1.svg",
						defaultLanguage: "en",
						mode: "light",
						uxMode: UX_MODE.POPUP,
					},
					modalConfig: {
						connectors: {
							[WALLET_CONNECTORS.AUTH]: {
								label: "auth",
								loginMethods: {
									google: {
										name: "Google",
										authConnectionId: "jelajahsinjai",
									},
								},
							},
						},
					},
				});

				await w3a.init();
				setWeb3auth(w3a);

				if (w3a.connected && w3a.connection?.ethereumProvider) {
					await handleConnectedProvider(w3a, w3a.connection);
				}
			} catch (error) {
				console.error("Web3Auth init error:", error);
			} finally {
				setIsInitializing(false);
			}
		};
		init();
	}, []);

	const handleConnectedProvider = async (w3a: Web3Auth, activeConnection?: Connection | null) => {
		const provider = activeConnection?.ethereumProvider ?? w3a.connection?.ethereumProvider;
		if (!provider) return;

		const suiKey = (await provider
			.request({ method: "private_key" })
			.catch(() => provider.request({ method: "eth_private_key" }))) as string;
		if (!suiKey) throw new Error("Unable to retrieve private key");

		const bytes = hexToUint8Array(suiKey);
		const kp = Ed25519Keypair.fromSecretKey(bytes);
		setWalletKeypair(kp);

		const userInfo = await w3a.getUserInfo();
		const authData = await w3a.getAuthTokenInfo();
		const idToken = authData?.idToken || userInfo.idToken || "";
		const suiAddr = kp.toSuiAddress();
		const userSub = userInfo.userId || userInfo.email || "";

		console.log("[Web3Auth] User Details (Use this 'sub' for ADMIN_GOOGLE_SUBS):", {
			email: userInfo.email,
			sub: userSub,
		});

		const newUser: GoogleUser = {
			sub: userSub,
			email: userInfo.email || "",
			name: userInfo.name || "",
			picture: userInfo.profileImage || "",
			suiAddress: suiAddr,
			jwt: idToken,
		};

		const syncedUser = await syncUserWithBackend(idToken, suiAddr);
		if (syncedUser && syncedUser.passportObjectId) {
			newUser.passportObjectId = syncedUser.passportObjectId;
		}

		setUser(newUser);
		return kp;
	};

	const syncUserWithBackend = async (jwt: string, suiAddress: string) => {
		if (!jwt) return null;
		try {
			const res = await fetch(API_ENDPOINTS.USER_REGISTER, {
				method: "POST",
				headers: { 
					"Content-Type": "application/json",
					"Authorization": `Bearer ${jwt}`
				},
				body: JSON.stringify({ suiAddress })
			});
			if (res.ok) {
				return await res.json();
			}
		} catch (err) {
			console.error("[USER] Failed to sync user to backend:", err);
		}
		return null;
	};

	const login = async () => {
		if (!web3auth) return;
		try {
			const connection = await web3auth.connect();
			if (!connection?.ethereumProvider && !web3auth.connection?.ethereumProvider) {
				throw new Error("Login failed");
			}
			await handleConnectedProvider(web3auth, connection);
		} catch (error) {
			console.error("Login error:", error);
		}
	};

	const logout = async () => {
		if (web3auth && web3auth.connected) {
			await web3auth.logout();
		}
		setUser(null);
		setWalletKeypair(undefined);
	};

	return (
		<GoogleAuthContext.Provider
			value={{
				user,
				walletKeypair,
				login,
				logout,
				isAuthenticated: !!user,
				isInitializing
			}}
		>
			{children}
		</GoogleAuthContext.Provider>
	);
}

export function useGoogleUser() {
	const context = useContext(GoogleAuthContext);
	if (context === undefined) {
		throw new Error("useGoogleUser must be used within a GoogleAuthProvider");
	}
	return context;
}
