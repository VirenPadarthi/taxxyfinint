import { useSyncExternalStore } from "react";

const KEY = "taxxy.workspace";
const listeners = new Set<() => void>();

let current: string | null =
  typeof window === "undefined" ? null : window.localStorage.getItem(KEY);

function emit() {
  for (const listener of listeners) listener();
}

export function setActiveWorkspace(id: string | null) {
  current = id;
  if (typeof window !== "undefined") {
    if (id) window.localStorage.setItem(KEY, id);
    else window.localStorage.removeItem(KEY);
  }
  emit();
}

export function useActiveWorkspace() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
}

/** Filter any row set by the active workspace; "all" passes everything through. */
export function scopeToWorkspace<T extends { workspace_id?: string | null }>(
  rows: T[] | undefined,
  workspaceId: string | null,
) {
  if (!rows) return [];
  if (!workspaceId) return rows;
  return rows.filter((row) => row.workspace_id === workspaceId);
}
