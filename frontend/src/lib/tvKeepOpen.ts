"use client";

import { useEffect } from "react";

/** iframe içindeki Tam ekran düğmesi yalnızca açar; kapatmaz. */
export const TV_ENTER_FULLSCREEN = "ekran-tv-enter-fullscreen";

export function requestTvFullscreen(localEl?: HTMLElement | null) {
  if (typeof window === "undefined") return;
  if (window.parent !== window) {
    window.parent.postMessage({ type: TV_ENTER_FULLSCREEN }, "*");
    return;
  }
  if (document.fullscreenElement) return;
  const el = localEl ?? document.documentElement;
  if (el.requestFullscreen) void el.requestFullscreen().catch(() => {});
}

/**
 * TV paneli kararmasın: ekran uyanık kilidi, destek yoksa küçük bir video akışı.
 * Üst pencerede çalışır; iframe bunu kabuğa bırakır.
 */
export function useTvKeepAwake(active: boolean) {
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    if (window.parent !== window) return;

    let stopped = false;
    let sentinel: WakeLockSentinel | null = null;
    let video: HTMLVideoElement | null = null;
    let stream: MediaStream | null = null;
    let drawTimer = 0;

    const acquireLock = async () => {
      if (stopped || document.hidden) return;
      const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinel> } };
      if (!nav.wakeLock) return;
      try {
        sentinel = await nav.wakeLock.request("screen");
        sentinel.addEventListener("release", () => {
          sentinel = null;
          if (!stopped && !document.hidden) void acquireLock();
        });
      } catch {
        sentinel = null;
      }
    };

    const startVideo = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 8;
      const ctx = canvas.getContext("2d");
      if (!ctx || typeof canvas.captureStream !== "function") return;
      stream = canvas.captureStream(1);
      video = document.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.srcObject = stream;
      video.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;bottom:0";
      document.body.appendChild(video);
      const paint = () => {
        ctx.fillStyle = ctx.fillStyle === "#010101" ? "#020202" : "#010101";
        ctx.fillRect(0, 0, 8, 8);
      };
      paint();
      drawTimer = window.setInterval(paint, 1000);
      void video.play().catch(() => {});
    };

    void acquireLock();
    startVideo();

    const onVisible = () => {
      if (!document.hidden) void acquireLock();
    };
    const onGesture = () => {
      void acquireLock();
      if (video) void video.play().catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pointerdown", onGesture);

    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", onGesture);
      if (drawTimer) window.clearInterval(drawTimer);
      void sentinel?.release().catch(() => {});
      stream?.getTracks().forEach((track) => track.stop());
      video?.remove();
    };
  }, [active]);
}
