// ---------------------------------------------------------------------------
// Talking to the service worker about rounds saved while offline.
//
// The worker queues rounds it can't send (public/sw.js). Browsers with
// Background Sync wake it to send them; Safari has no Background Sync, so the
// page also asks whenever there is likely to be a connection again.
// ---------------------------------------------------------------------------

interface RoundQueueMessage {
  type: "round-queue";
  // Ids of the sessions with rounds still waiting to be sent
  waiting: string[];
  // Why the server refused a round, for each it refused. They are not retried.
  rejected: string[];
}

export function requestRoundSync(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: "sync-rounds" })).catch(() => {});
}

/** Calls back after each attempt to send the queue. Returns an unsubscribe function. */
export function onRoundQueue(callback: (message: RoundQueueMessage) => void): () => void {
  if (!("serviceWorker" in navigator)) return () => {};
  const handler = (event: MessageEvent) => {
    if (event.data?.type === "round-queue") callback(event.data as RoundQueueMessage);
  };
  navigator.serviceWorker.addEventListener("message", handler);
  return () => navigator.serviceWorker.removeEventListener("message", handler);
}
