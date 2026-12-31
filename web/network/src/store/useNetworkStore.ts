import { create } from "zustand";
import type { WindowIndex } from "../data/agents";
export type Emphasis = "contacts" | "activity" | "links" | null;
type State = {
  selected: string | null;
  hover: string | null;
  period: WindowIndex;
  list: boolean;
  paused: boolean;
  emphasis: Emphasis;
  camera: { command: "in" | "out" | "home" | "fit"; seq: number };
  pick: (id: string | null) => void;
  change: (v: Partial<State>) => void;
  control: (command: State["camera"]["command"]) => void;
};
export const useNetworkStore = create<State>((set) => ({
  selected: null,
  hover: null,
  period: 1,
  list: false,
  paused: false,
  emphasis: null,
  camera: { command: "home", seq: 0 },
  pick: (id) => set({ selected: id, hover: null, list: false }),
  change: (v) => set(v),
  control: (command) =>
    set((s) => ({
      camera: { command, seq: s.camera.seq + 1 },
      ...(command === "home" || command === "fit"
        ? { selected: null, hover: null }
        : {}),
    })),
}));
