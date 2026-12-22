"use client";
import { useEffect } from "react";
import { onRoundQueue, requestRoundSync } from "@/lib/offline";

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;

    navigator.serviceWorker
      .register("/sw.js")
      .catch((err) => console.warn("SW registration failed:", err));

    const onVisible = () => {
      if (document.visibilityState === "visible") requestRoundSync();
    };
    requestRoundSync();
    window.addEventListener("online", requestRoundSync);
    document.addEventListener("visibilitychange", onVisible);
    const unsubscribe = onRoundQueue(({ rejected }) => {
      if (rejected.length > 0) {
        alert(`Some scores saved offline couldn't be added:\n\n${rejected.join("\n")}`);
      }
    });

    return () => {
      window.removeEventListener("online", requestRoundSync);
      document.removeEventListener("visibilitychange", onVisible);
      unsubscribe();
    };
  }, []);
  return null;
}
