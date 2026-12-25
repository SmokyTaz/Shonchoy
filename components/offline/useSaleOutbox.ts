import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createSaleOutbox,
  type OutboxEntry,
  type SendFn,
} from '../../services/saleOutbox';

const FLUSH_EVERY_MS = 30_000;

function browserStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Keeps this device's unsent sales for one signed-in account, sends them when
 * the connection is back, and reports what happened.
 */
export function useSaleOutbox(uid: string, send: SendFn, onSent?: (count: number) => void) {
  const outbox = useMemo(() => createSaleOutbox({ uid, storage: browserStorage() }), [uid]);
  const [entries, setEntries] = useState<OutboxEntry[]>(() => outbox.list());
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false
  );
  const [busy, setBusy] = useState(false);
  const sendRef = useRef(send);
  const onSentRef = useRef(onSent);
  useEffect(() => {
    sendRef.current = send;
    onSentRef.current = onSent;
  });

  useEffect(() => {
    setEntries(outbox.list());
    return outbox.subscribe(setEntries);
  }, [outbox]);

  // Another tab on the same device can add or send sales too.
  useEffect(() => {
    const onStorage = () => setEntries(outbox.list());
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [outbox]);

  const sendNow = useCallback(async () => {
    if (!outbox.list().some((e) => e.status === 'waiting')) return;
    setBusy(true);
    try {
      const report = await outbox.flush((body, shopId) => sendRef.current(body, shopId));
      if (report.sent.length) onSentRef.current?.(report.sent.length);
    } finally {
      setBusy(false);
    }
  }, [outbox]);

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      void sendNow();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [sendNow]);

  const hasWaiting = entries.some((e) => e.status === 'waiting');
  useEffect(() => {
    if (!hasWaiting) return;
    void sendNow();
    const timer = window.setInterval(() => void sendNow(), FLUSH_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [hasWaiting, sendNow]);

  return {
    outbox,
    entries,
    online,
    busy,
    sendNow,
    retry: (id: string, dropExpectedTotal: boolean) => {
      outbox.retry(id, { dropExpectedTotal });
      void sendNow();
    },
    discard: (id: string) => outbox.discard(id),
    discardAll: () => outbox.discardAll(),
  };
}
