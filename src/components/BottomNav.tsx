"use client";

import { Home, History, MapPin, Search, User, Megaphone } from "lucide-react";
import { useLanguage } from "@/lib/LanguageContext";

interface BottomNavProps {
	activeTab: string;
	onTabChange: (tab: string) => void;
}

export default function BottomNav({ activeTab, onTabChange }: BottomNavProps) {
	const { t } = useLanguage();
	const tabs = [
		{ id: "home", label: t.home, icon: Home },
		{ id: "browse", label: t.browse, icon: Search },
		{ id: "checkin", label: t.checkin, icon: MapPin, primary: true },
		{ id: "aduan", label: t.aduan, icon: Megaphone },
		{ id: "history", label: t.history, icon: History },
		{ id: "profile", label: t.profile, icon: User },
	];

	return (
		<div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[5000] w-[94%] max-w-lg">
			<div className="bg-white/90 backdrop-blur-xl border border-gray-200 rounded-2xl shadow-2xl flex items-center justify-between px-1.5 py-2.5">
				{tabs.map((tab) => (
					<button
						key={tab.id}
						onClick={() => onTabChange(tab.id)}
						className={`flex flex-col items-center justify-center transition-all ${
							tab.primary 
								? "bg-blue-600 text-white p-3 -mt-10 rounded-full shadow-lg shadow-blue-200 mx-1" 
								: "flex-1 text-gray-400 hover:text-blue-500 min-w-0"
						} ${activeTab === tab.id && !tab.primary ? "text-blue-600 scale-105" : ""}`}
					>
						<tab.icon size={tab.primary ? 26 : 20} />
						{!tab.primary && (
							<span className="text-[9px] mt-1 font-medium whitespace-nowrap">{tab.label}</span>
						)}
					</button>
				))}
			</div>
		</div>
	);
}
