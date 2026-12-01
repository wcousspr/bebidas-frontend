import { useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "../../contexts/useAuth";
import { adminErrorMessage, type AdminRequest } from "../../services/adminRequest";
import type { EditSnapshot } from "../../services/adminSnapshot";

type Mode = "edit" | "delete" | "upload";

export type EditWorkspace<T> = {
  id: number;
  mode: Mode;
  original?: Readonly<T>;
  snapshot?: EditSnapshot<T>;
  latest?: EditSnapshot<T>;
  loading: boolean;
  reviewing: boolean;
  error?: string;
  confirmed?: string;
};

export function useEditSnapshot<T>(
  load: (id: number, request: AdminRequest, signal: AbortSignal) => Promise<EditSnapshot<T>>,
) {
  const { request } = useAuth();
  const [workspace, setWorkspace] = useState<EditWorkspace<T> | null>(null);
  const pending = useRef<AbortController | null>(null);

  useLayoutEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, [request]);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setWorkspace(null);
  }

  function requireReview() {
    setWorkspace((value) => value && { ...value, reviewing: true, latest: undefined });
  }

  function accept(snapshot: EditSnapshot<T>) {
    setWorkspace((value) => value && {
      ...value, original: snapshot.data, snapshot, latest: undefined, reviewing: false, error: undefined,
    });
  }

  function showLatest(latest: EditSnapshot<T>) {
    setWorkspace((value) => value && { ...value, latest });
  }

  async function consult(
    target: EditWorkspace<T>,
    receive: (snapshot: EditSnapshot<T>) => void | Promise<void>,
    fail?: (error: unknown) => void,
  ) {
    if (!request) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setWorkspace({ ...target, latest: undefined, loading: true, error: undefined });
    try {
      const snapshot = await load(target.id, request, controller.signal);
      if (pending.current !== controller) return;
      await receive(snapshot);
    } catch (error) {
      if (pending.current !== controller) return;
      setWorkspace((value) => value && { ...value, error: adminErrorMessage(error) });
      fail?.(error);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setWorkspace((value) => value && { ...value, loading: false });
      }
    }
  }

  function open(id: number, mode: Mode, initialize: (data: Readonly<T>) => void) {
    return consult({ id, mode, loading: true, reviewing: false }, (snapshot) => {
      initialize(snapshot.data);
      accept(snapshot);
    });
  }

  function review() {
    if (!workspace) return;
    return consult(workspace, showLatest);
  }

  return { workspace, open, review, accept, close, requireReview, consult, showLatest };
}
