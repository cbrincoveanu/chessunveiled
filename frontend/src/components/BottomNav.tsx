import {
  BookOpen,
  FileSearch,
  Puzzle,
  Swords,
  UserRound,
} from "lucide-react";
import type { AuthUser, NavTab } from "../types";

interface TopHeaderProps {
  active: NavTab;
  onChange: (tab: NavTab) => void;
  conflictCount?: number;
  user: AuthUser;
  onProfile: () => void;
  profileOpen: boolean;
}

const ITEMS: Array<{ id: NavTab; label: string; icon: typeof Swords }> = [
  { id: "train", label: "Train", icon: Swords },
  { id: "puzzles", label: "Puzzles", icon: Puzzle },
  { id: "repertoire", label: "Repertoire", icon: BookOpen },
  { id: "games", label: "Games", icon: FileSearch },
];

export function TopHeader({
  active,
  onChange,
  conflictCount = 0,
  user,
  onProfile,
  profileOpen,
}: TopHeaderProps) {
  return (
    <header className="sticky top-0 z-40 bg-[#111820]/95 backdrop-blur border-b border-slate-800">
      <div className="max-w-6xl mx-auto px-3 sm:px-4 h-14 flex items-center justify-between gap-2">
        <button
          onClick={() => onChange("train")}
          className="flex items-center gap-2.5 shrink-0"
          aria-label="Chess Unveiled home"
        >
          <span className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 text-lg font-bold">
            ♞
          </span>
          <span className="font-semibold tracking-tight text-slate-100">
            Chess Unveiled
          </span>
        </button>

        <nav className="hidden md:flex items-center gap-1">
          {ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onChange(item.id)}
                className={`relative flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium transition ${
                  isActive
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
                {item.id === "repertoire" && conflictCount > 0 && (
                  <span className="ml-0.5 px-1.5 rounded-full text-[10px] font-bold bg-rose-500 text-white">
                    {conflictCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <button
          onClick={onProfile}
          className={`flex items-center gap-2 pl-2 pr-2.5 py-1.5 rounded-lg border text-xs font-medium transition ${
            profileOpen
              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
              : "bg-slate-900/70 border-slate-700 text-slate-300 hover:text-slate-100"
          }`}
          aria-label="Open account menu and settings"
        >
          <span className="w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center">
            <UserRound className="w-3.5 h-3.5" />
          </span>
          <span className="hidden sm:inline max-w-[150px] truncate">
            {user.lichess_username}
          </span>
        </button>
      </div>
    </header>
  );
}

export function BottomNav({
  active,
  onChange,
  conflictCount = 0,
}: {
  active: NavTab;
  onChange: (tab: NavTab) => void;
  conflictCount?: number;
}) {
  return (
    <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#111820]/95 backdrop-blur border-t border-slate-800 safe-bottom">
      <div className="grid grid-cols-4 h-15">
        {ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onChange(item.id)}
              className={`relative flex flex-col items-center justify-center gap-0.5 transition ${
                isActive ? "text-emerald-400" : "text-slate-400 active:text-slate-200"
              }`}
            >
              <div className="relative">
                <Icon className="w-5 h-5" />
                {item.id === "repertoire" && conflictCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-4 h-4 px-1 rounded-full text-[10px] font-bold bg-rose-500 text-white flex items-center justify-center">
                    {conflictCount}
                  </span>
                )}
              </div>
              <span className="text-[10px] font-medium leading-none">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
