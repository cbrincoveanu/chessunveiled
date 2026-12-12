import { useEffect, useRef, useState } from "react";
import { Chessground } from "chessground";
import type { Api } from "chessground/api";
import type { Key } from "chessground/types";
import type { DrawShape } from "chessground/draw";
import { Chess } from "chess.js";
import type { ArrowShape, Color } from "../types";

interface ChessBoardProps {
  fen: string;
  orientation: Color;
  interactive?: boolean;
  movableColor?: Color | "both" | "none";
  legalDests?: Record<string, string[]>;
  lastMove?: [string, string] | null;
  check?: boolean;
  shapes?: ArrowShape[];
  onMove?: (uci: string) => void;
}

function normalizeFullFen(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length === 4 ? `${parts.join(" ")} 0 1` : fen;
}

function computeLocalDests(fen: string): Map<Key, Key[]> {
  const map = new Map<Key, Key[]>();
  try {
    const chess = new Chess(normalizeFullFen(fen));
    for (const m of chess.moves({ verbose: true })) {
      const arr = map.get(m.from as Key) ?? [];
      if (!arr.includes(m.to as Key)) arr.push(m.to as Key);
      map.set(m.from as Key, arr);
    }
  } catch {
    // ignore invalid fen
  }
  return map;
}

function needsPromotion(fen: string, from: string, to: string): boolean {
  try {
    const chess = new Chess(normalizeFullFen(fen));
    const piece = chess.get(from as never);
    if (!piece || piece.type !== "p") return false;
    return (piece.color === "w" && to[1] === "8") || (piece.color === "b" && to[1] === "1");
  } catch {
    return false;
  }
}

export function ChessBoard({
  fen,
  orientation,
  interactive = false,
  movableColor = "none",
  legalDests,
  lastMove,
  check = false,
  shapes = [],
  onMove,
}: ChessBoardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  const fenRef = useRef(fen);
  onMoveRef.current = onMove;
  fenRef.current = fen;

  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string; color: Color } | null>(
    null
  );

  // Initialize Chessground once
  useEffect(() => {
    if (!containerRef.current) return;
    const api = Chessground(containerRef.current, {
      fen: normalizeFullFen(fen),
      orientation,
      coordinates: true,
      animation: { enabled: true, duration: 180 },
      draggable: { enabled: true, showGhost: true },
      selectable: { enabled: true },
      drawable: { enabled: true, visible: true },
      movable: {
        free: false,
        color: interactive && movableColor !== "none" ? movableColor : undefined,
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            if (!onMoveRef.current) return;
            if (needsPromotion(fenRef.current, orig, dest)) {
              const turn = normalizeFullFen(fenRef.current).split(" ")[1] === "w" ? "white" : "black";
              setPendingPromo({ from: orig, to: dest, color: turn });
              return;
            }
            onMoveRef.current(`${orig}${dest}`);
          },
        },
      },
    });
    cgRef.current = api;
    const el = containerRef.current;
    // Clear Chessground's memoized getBoundingClientRect() right before any pointer
    // interaction starts so dynamic layout shifts above the board (e.g. EvalBar or
    // banners appearing/disappearing) can never cause a vertical click/drag offset.
    const clearBounds = () => {
      cgRef.current?.state.dom.bounds.clear();
    };
    el.addEventListener("mousedown", clearBounds, { capture: true });
    el.addEventListener("touchstart", clearBounds, { capture: true, passive: true });
    return () => {
      el.removeEventListener("mousedown", clearBounds, { capture: true });
      el.removeEventListener("touchstart", clearBounds, { capture: true });
      api.destroy();
      cgRef.current = null;
    };
  }, []);

  // Sync props to Chessground cleanly
  useEffect(() => {
    const api = cgRef.current;
    if (!api) return;

    const fullFen = normalizeFullFen(fen);
    const turnColor: Color = fullFen.split(" ")[1] === "w" ? "white" : "black";

    let destsMap = new Map<Key, Key[]>();
    if (interactive && movableColor !== "none") {
      if (legalDests) {
        for (const [k, vals] of Object.entries(legalDests)) {
          destsMap.set(k as Key, vals as Key[]);
        }
      } else {
        destsMap = computeLocalDests(fullFen);
      }
    }

    const cgShapes: DrawShape[] = shapes.map((s) => ({
      orig: s.orig as Key,
      dest: s.dest as Key | undefined,
      brush: s.brush,
    }));

    api.state.dom.bounds.clear();
    api.set({
      fen: fullFen,
      orientation,
      turnColor,
      check: check ? turnColor : false,
      lastMove: lastMove ? ([lastMove[0] as Key, lastMove[1] as Key] as [Key, Key]) : undefined,
      movable: {
        free: false,
        color: interactive && movableColor !== "none" ? movableColor : undefined,
        dests: destsMap,
        showDests: true,
      },
      drawable: {
        autoShapes: cgShapes,
      },
    });
  }, [fen, orientation, interactive, movableColor, legalDests, lastMove, check, shapes]);

  const pickPromotion = (piece: "q" | "r" | "b" | "n") => {
    if (!pendingPromo || !onMoveRef.current) return;
    const uci = `${pendingPromo.from}${pendingPromo.to}${piece}`;
    setPendingPromo(null);
    onMoveRef.current(uci);
  };

  return (
    <div className="relative w-full max-w-[min(100vw-1rem,520px)] mx-auto aspect-square">
      <div ref={containerRef} className="w-full h-full" />

      {pendingPromo && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 backdrop-blur-[2px] rounded-lg">
          <div className="bg-[#161d26] border border-slate-700 rounded-xl p-3 shadow-2xl">
            <div className="text-xs text-slate-400 text-center mb-2 font-medium">Promote pawn to</div>
            <div className="flex gap-2">
              {(["q", "r", "b", "n"] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => pickPromotion(p)}
                  className="w-12 h-12 rounded-lg bg-slate-800 hover:bg-emerald-600/30 border border-slate-600 hover:border-emerald-500 text-2xl flex items-center justify-center transition"
                >
                  {pendingPromo.color === "white"
                    ? { q: "♕", r: "♖", b: "♗", n: "♘" }[p]
                    : { q: "♛", r: "♜", b: "♝", n: "♞" }[p]}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
