import { create } from "zustand";

export interface PermissionRequest {
  id: string;
  tool: string;
  risk: "R0" | "R1" | "R2" | "R3" | "R4";
  title: string;
  detail: string;
  preview?: unknown;
  scopes?: Array<"once" | "session" | "always">;
  canUndo?: boolean;
}

interface PermissionState {
  pending: PermissionRequest[];
  add: (request: PermissionRequest) => void;
  remove: (id: string) => void;
  clear: () => void;
}

export const usePermissionStore = create<PermissionState>()((set) => ({
  pending: [],
  add: (request) =>
    set((state) => ({
      pending: state.pending.some((item) => item.id === request.id)
        ? state.pending
        : [...state.pending, request],
    })),
  remove: (id) =>
    set((state) => ({ pending: state.pending.filter((item) => item.id !== id) })),
  clear: () => set({ pending: [] }),
}));
