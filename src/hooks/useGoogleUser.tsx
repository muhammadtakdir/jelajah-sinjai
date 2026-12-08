"use client";

import { useState, useEffect, useRef, createContext, useContext, ReactNode } from "react";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { jwtDecode } from "jwt-decode";
import {
	Web3Auth,
	WEB3AUTH_NETWORK,
	WALLET_CONNECTORS,
	UX_MODE,
	CHAIN_NAMESPACES,
	CONNECTOR_EVENTS,
	MFA_LEVELS,
	AUTH_CONNECTION,
	type CustomChainConfig,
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
	resetAuthSession: () => Promise<void>;
	isLoggingIn: boolean;
	getFreshJwt: (forceRefresh?: boolean) => Promise<string>;
	authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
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

const W3A_STORAGE_PREFIXES = ["auth_store", "web3auth", "w3a", "openlogin", "torus"];

function clearWeb3AuthStorage() {
	if (typeof window === "undefined") return;
	for (const store of [window.localStorage, window.sessionStorage]) {
		try {
			const keys: string[] = [];
			for (let i = 0; i < store.length; i++) {
				const k = store.key(i);
				if (k) keys.push(k);
			}
			keys.forEach((k) => {
				const lk = k.toLowerCase();
				if (W3A_STORAGE_PREFIXES.some((p) => lk.startsWith(p))) store.removeItem(k);
			});
		} catch {}
	}
}

function purgeLegacyV9Storage() {
	try {
		window.localStorage.removeItem("openlogin_store");
		window.localStorage.removeItem("Web3Auth-cachedAdapter");
	} catch {}
}

const isMainnet = process.env.NEXT_PUBLIC_SUI_NETWORK === "mainnet";
const suiChain: CustomChainConfig = {
	chainNamespace: CHAIN_NAMESPACES.OTHER,
	chainId: isMainnet ? "sui-mainnet" : "sui-testnet",
	rpcTarget: isMainnet
		? process.env.NEXT_PUBLIC_SUI_MAINNET_URL || "https://fullnode.mainnet.sui.io:443"
		: process.env.NEXT_PUBLIC_SUI_TESTNET_URL || "https://fullnode.testnet.sui.io:443",
	displayName: isMainnet ? "Sui Mainnet" : "Sui Testnet",
	blockExplorerUrl: `https://suiscan.xyz/${isMainnet ? "mainnet" : "testnet"}`,
	ticker: "SUI",
	tickerName: "Sui",
	decimals: 9,
	logo: "https://cryptologos.cc/logos/sui-sui-logo.png",
};

function isJwtNearExpiry(token?: string | null): boolean {
	if (!token) return true;
	try {
		const decoded = jwtDecode<{ exp?: number }>(token);
		if (!decoded?.exp) return false;
		return decoded.exp * 1000 - Date.now() <= 60_000;
	} catch {
		return true;
	}
}

export function GoogleAuthProvider({ children }: { children: ReactNode }) {
	const [user, setUser] = useState<GoogleUser | null>(null);
	const [walletKeypair, setWalletKeypair] = useState<Ed25519Keypair | undefined>(undefined);
	const [web3auth, setWeb3auth] = useState<Web3Auth | null>(null);
	const [isInitializing, setIsInitializing] = useState(true);
	const [isLoggingIn, setIsLoggingIn] = useState(false);
	const initStartedRef = useRef(false);
	const handlingConnectionRef = useRef<Promise<void> | null>(null);

	const web3authRef = useRef<Web3Auth | null>(null);
	const userRef = useRef<GoogleUser | null>(null);

	useEffect(() => {
		userRef.current = user;
	}, [user]);

	// Initialize Web3Auth on mount
	useEffect(() => {
		if (initStartedRef.current) return;
		initStartedRef.current = true;
		const init = async () => {
			try {
				purgeLegacyV9Storage();
				const host = window.location.hostname;
				if (host !== "localhost" && host !== "jelajah-sinjai.vercel.app") {
					console.warn("[Web3Auth] Origin", window.location.origin, "harus di-whitelist di Web3Auth Dashboard.");
				}
				const clientId = process.env.NEXT_PUBLIC_WEB3AUTH_CLIENT_ID || "";

				const w3a = new Web3Auth({
					clientId,
					web3AuthNetwork: WEB3AUTH_NETWORK.SAPPHIRE_DEVNET,
					chains: [suiChain],
					defaultChainId: suiChain.chainId,
					mfaLevel: MFA_LEVELS.NONE,
					uiConfig: {
						appName: "Jelajah Sinjai",
						theme: { primary: "#2563eb" },
						logoLight: "https://web3auth.io/images/w3a-L-Favicon-1.svg",
						logoDark: "https://web3auth.io/images/w3a-D-Favicon-1.svg",
						defaultLanguage: "en",
						mode: "light",
						uxMode: UX_MODE.REDIRECT,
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

				web3authRef.current = w3a;
				w3a.on(CONNECTOR_EVENTS.CONNECTED, () => {
					void safeHandleConnected(w3a);
				});
				w3a.on(CONNECTOR_EVENTS.ERRORED, (e: unknown) => {
					console.error("[Web3Auth] error:", e);
					setIsLoggingIn(false);
				});
				w3a.on(CONNECTOR_EVENTS.REHYDRATION_ERROR, (e: unknown) => {
					console.warn("[Web3Auth] rehydration error:", e);
					clearWeb3AuthStorage();
					setIsLoggingIn(false);
				});

				await w3a.init();
				setWeb3auth(w3a);

				if (w3a.connected) {
					await safeHandleConnected(w3a);
				}
			} catch (error) {
				console.error("Web3Auth init error:", error);
			} finally {
				setIsInitializing(false);
			}
		};
		init();
	}, []);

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

	const getFreshJwt = async (forceRefresh = false): Promise<string> => {
		const currentUser = userRef.current;
		const currentToken = currentUser?.jwt || "";
		if (!forceRefresh && currentToken && !isJwtNearExpiry(currentToken)) {
			return currentToken;
		}

		const w3a = web3authRef.current;
		if (w3a && w3a.connected) {
			try {
				let freshToken = "";
				try {
					const authData = await w3a.getAuthTokenInfo();
					freshToken = authData?.idToken || "";
				} catch {
					// fallback ke getUserInfo
				}
				if (!freshToken) {
					const ui = await w3a.getUserInfo().catch(() => null);
					freshToken = ui?.idToken || "";
				}
				if (freshToken) {
					if (userRef.current) {
						const updated = { ...userRef.current, jwt: freshToken };
						userRef.current = updated;
						setUser((prev) => (prev ? { ...prev, jwt: freshToken } : prev));
					}
					return freshToken;
				}
			} catch (err) {
				console.error("[AUTH] Failed to refresh JWT:", err);
			}
		}

		return currentToken;
	};

	const authFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
		const token = await getFreshJwt(false);
		if (!token) {
			throw new Error("Silakan login terlebih dahulu.");
		}

		const buildInit = (bearer: string): RequestInit => {
			const headers = new Headers(init.headers || {});
			headers.set("Authorization", `Bearer ${bearer}`);
			return { ...init, headers };
		};

		let res = await fetch(input, buildInit(token));
		if (res.status === 401 || res.status === 403) {
			const refreshed = await getFreshJwt(true);
			if (refreshed && refreshed !== token) {
				if (userRef.current?.suiAddress) {
					syncUserWithBackend(refreshed, userRef.current.suiAddress).catch(() => {});
				}
				res = await fetch(input, buildInit(refreshed));
			}
		}
		return res;
	};

	const safeHandleConnected = (w3a: Web3Auth): Promise<void> => {
		if (handlingConnectionRef.current) return handlingConnectionRef.current;
		if (userRef.current) return Promise.resolve();
		const p = (async () => {
			try {
				await handleConnectedProvider(w3a, w3a.connection);
			} catch (err) {
				console.error("[Web3Auth] handle connected failed:", err);
			} finally {
				setIsLoggingIn(false);
				handlingConnectionRef.current = null;
			}
		})();
		handlingConnectionRef.current = p;
		return p;
	};

	const handleConnectedProvider = async (w3a: Web3Auth, activeConnection?: Connection | null) => {
		const provider: any = activeConnection?.ethereumProvider ?? w3a.connection?.ethereumProvider ?? (w3a as any).provider;
		if (!provider) return;

		const suiKey = (await provider
			.request({ method: "private_key" })
			.catch(() => provider.request({ method: "eth_private_key" }))) as string;
		if (!suiKey) throw new Error("Unable to retrieve private key");

		const bytes = hexToUint8Array(suiKey);
		const kp = Ed25519Keypair.fromSecretKey(bytes);
		setWalletKeypair(kp);

		const userInfo = await w3a.getUserInfo();
		const authData = await w3a.getAuthTokenInfo().catch(() => null);
		const idToken = authData?.idToken || userInfo.idToken || "";
		const suiAddr = kp.toSuiAddress();
		const userSub = userInfo.userId || userInfo.email || "";

		if (process.env.NODE_ENV === "development") {
			console.log("[Web3Auth] User initialized:", { sub: userSub });
		}

		const newUser: GoogleUser = {
			sub: userSub,
			email: userInfo.email || "",
			name: userInfo.name || "",
			picture: userInfo.profileImage || "",
			suiAddress: suiAddr,
			jwt: idToken,
		};

		let syncedUser = await syncUserWithBackend(idToken, suiAddr);
		if (!syncedUser) {
			const retryToken = await w3a.getAuthTokenInfo().then((d) => d?.idToken).catch(() => "");
			if (retryToken && retryToken !== idToken) {
				newUser.jwt = retryToken;
				syncedUser = await syncUserWithBackend(retryToken, suiAddr);
			}
		}
		if (syncedUser && syncedUser.passportObjectId) {
			newUser.passportObjectId = syncedUser.passportObjectId;
		}

		userRef.current = newUser;
		setUser(newUser);
		return kp;
	};

	const login = async () => {
		const activeW3a = web3auth || web3authRef.current;
		if (!activeW3a) return;
		setIsLoggingIn(true);
		try {
			let connection: Connection | null = null;
			try {
				connection = await activeW3a.connectTo(WALLET_CONNECTORS.AUTH, {
					authConnection: AUTH_CONNECTION.GOOGLE,
					authConnectionId: "jelajahsinjai",
				} as any);
			} catch (e) {
				console.warn("[Web3Auth] connectTo failed, fallback to connect():", e);
				connection = await activeW3a.connect();
			}
			if (connection || activeW3a.connected) {
				await safeHandleConnected(activeW3a);
			}
		} catch (error) {
			console.error("Login error:", error);
		} finally {
			setIsLoggingIn(false);
		}
	};

	const resetAuthSession = async () => {
		const activeW3a = web3auth || web3authRef.current;
		try {
			if (activeW3a?.connected) await activeW3a.logout();
		} catch {}
		clearWeb3AuthStorage();
		try {
			document.querySelectorAll('[id^="auth-iframe"], [id^="w3a-"]').forEach((el) => el.remove());
		} catch {}
		userRef.current = null;
		setUser(null);
		setWalletKeypair(undefined);
		window.location.replace(window.location.origin + window.location.pathname);
	};

	const logout = async () => {
		const activeW3a = web3auth || web3authRef.current;
		if (activeW3a && activeW3a.connected) {
			await activeW3a.logout();
		}
		userRef.current = null;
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
				resetAuthSession,
				isLoggingIn,
				getFreshJwt,
				authFetch,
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
