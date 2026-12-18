"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { setAuthToken } from "@/lib/api";
import { hasPermission, isAdminRole } from "@/lib/permissions";
import { TV_ENTER_FULLSCREEN, useTvKeepAwake } from "@/lib/tvKeepOpen";

type TabId = "1" | "1b" | "2" | "3" | "4" | "5";

const IFRAME_SRC: Record<TabId, string> = {
  "1": "/ekran1/icerik",
  "1b": "/ekran1b/icerik",
  "2": "/ekran2/icerik",
  "3": "/ekran3/icerik",
  "4": "/ekran4/icerik",
  "5": "/ekran5/icerik",
};

const ROUTE: Record<TabId, string> = {
  "1": "/ekran1",
  "1b": "/ekran1b",
  "2": "/ekran2",
  "3": "/ekran3",
  "4": "/ekran4",
  "5": "/ekran5",
};

function firstAllowedRoute(
  can1: boolean,
  can2: boolean,
  can3: boolean,
  can4: boolean,
  can5: boolean
): string | null {
  if (can1) return ROUTE["1"];
  if (can2) return ROUTE["2"];
  if (can3) return ROUTE["3"];
  if (can4) return ROUTE["4"];
  if (can5) return ROUTE["5"];
  return null;
}

export default function TvEkranlarShell({ active }: { active: TabId }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  const can1 = isAdminRole() || hasPermission("ekran1");
  const can2 = isAdminRole() || hasPermission("ekran2");
  const can3 = isAdminRole() || hasPermission("ekran3");
  const can4 = isAdminRole() || hasPermission("ekran4");
  const can5 = isAdminRole() || hasPermission("ekran5");

  const allowedForActive =
    (active === "1" && can1) ||
    (active === "1b" && can1) ||
    (active === "2" && can2) ||
    (active === "3" && can3) ||
    (active === "4" && can4) ||
    (active === "5" && can5);

  useEffect(() => {
    const token = window.localStorage.getItem("auth_token");
    if (!token) {
      window.location.href = "/";
      return;
    }
    setAuthToken(token);
    if (!can1 && !can2 && !can3 && !can4 && !can5) {
      window.location.href = "/";
      return;
    }
    if (!allowedForActive) {
      const fallback = firstAllowedRoute(can1, can2, can3, can4, can5);
      if (fallback) router.replace(fallback);
      else window.location.href = "/";
      return;
    }
    setReady(true);
  }, [can1, can2, can3, can4, can5, allowedForActive, router]);

  /** iframe içi "Tam ekran" tüm pencereye yayılır; tam ekranda TV şeridini gizle */
  const [shellFs, setShellFs] = useState(false);
  const [resumeFs, setResumeFs] = useState(false);
  const [holdPct, setHoldPct] = useState(0);
  const fsLockRef = useRef(false);
  const allowExitRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  useTvKeepAwake(ready && allowedForActive);

  const enterStartedRef = useRef(0);

  const enterFullscreen = () => {
    if (document.fullscreenElement) return;
    const now = Date.now();
    if (now - enterStartedRef.current < 800) return;
    enterStartedRef.current = now;
    allowExitRef.current = false;
    fsLockRef.current = true;
    setResumeFs(false);
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
    const run = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
    if (!run) {
      setResumeFs(true);
      return;
    }
    try {
      const result = run();
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch(() => {
          if (!document.fullscreenElement) setResumeFs(true);
        });
      }
    } catch {
      if (!document.fullscreenElement) setResumeFs(true);
    }
  };

  const exitFullscreen = () => {
    allowExitRef.current = true;
    fsLockRef.current = false;
    setResumeFs(false);
    setHoldPct(0);
    if (document.fullscreenElement) void document.exitFullscreen();
  };

  useEffect(() => {
    let lastRelock = 0;
    const onFs = () => {
      const on = Boolean(document.fullscreenElement);
      setShellFs(on);
      if (on) {
        setResumeFs(false);
        fsLockRef.current = true;
        return;
      }
      if (!fsLockRef.current || allowExitRef.current) return;
      const now = Date.now();
      if (now - lastRelock < 1200) {
        setResumeFs(true);
        return;
      }
      lastRelock = now;
      void document.documentElement.requestFullscreen().then(() => setResumeFs(false)).catch(() => setResumeFs(true));
    };
    document.addEventListener("fullscreenchange", onFs);
    onFs();
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const type = e.data?.type;
      if (type !== TV_ENTER_FULLSCREEN && type !== "ekran-tv-toggle-fullscreen") return;
      if (document.fullscreenElement) return;
      enterFullscreen();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const stopHold = () => {
    if (holdTimerRef.current != null) {
      window.clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setHoldPct(0);
  };

  const startHold = () => {
    stopHold();
    const started = Date.now();
    const need = 2800;
    holdTimerRef.current = window.setInterval(() => {
      const pct = Math.min(100, ((Date.now() - started) / need) * 100);
      setHoldPct(pct);
      if (pct >= 100) {
        stopHold();
        exitFullscreen();
      }
    }, 40);
  };

  const tabs = useMemo(() => {
    const t: { id: TabId; label: string; href: string }[] = [];
    if (can1) t.push({ id: "1", label: "EKRAN1", href: ROUTE["1"] });
    if (can1) t.push({ id: "1b", label: "2. MODEL", href: ROUTE["1b"] });
    if (can2) t.push({ id: "2", label: "EKRAN2", href: ROUTE["2"] });
    if (can3) t.push({ id: "3", label: "EKRAN3", href: ROUTE["3"] });
    if (can4) t.push({ id: "4", label: "EKRAN4", href: ROUTE["4"] });
    if (can5) t.push({ id: "5", label: "EKRAN5", href: ROUTE["5"] });
    return t;
  }, [can1, can2, can3, can4, can5]);

  if (!ready || !allowedForActive) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 text-slate-600 dark:bg-slate-900 dark:text-slate-400">
        Yükleniyor…
      </div>
    );
  }

  const iframeSrc = IFRAME_SRC[active];

  return (
    <div className="fixed inset-0 z-[100] flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-slate-200 dark:bg-slate-950">
      <header
        className={`z-[101] flex min-h-0 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-slate-300 bg-white px-2 py-1.5 shadow-sm sm:gap-2 sm:px-3 sm:py-2 dark:border-slate-600 dark:bg-slate-900 ${
          shellFs ? "hidden" : ""
        }`}
        aria-hidden={shellFs}
      >
        <nav className="flex flex-wrap gap-1" aria-label="TV ekranları">
          {tabs.map((t) => {
            const on = active === t.id;
            return (
              <Link
                key={t.id}
                href={t.href}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition sm:px-3 sm:py-1.5 sm:text-sm ${
                  on
                    ? t.id === "1b"
                      ? "bg-violet-600 text-white shadow-sm"
                      : "bg-teal-600 text-white shadow-sm"
                    : t.id === "1b"
                      ? "border border-violet-300 bg-violet-50 text-violet-700 hover:bg-violet-100 dark:border-violet-700 dark:bg-violet-950/40 dark:text-violet-300 dark:hover:bg-violet-900/50"
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                }`}
              >
                {t.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={enterFullscreen}
            className="shrink-0 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800 sm:px-3 sm:py-1.5 sm:text-sm"
          >
            Tam ekran
          </button>
          <Link
            href="/"
            onClick={(e) => {
              if (!window.confirm("TV ekranından çıkıp üretim sayfasına dönülsün mü?")) {
                e.preventDefault();
              }
            }}
            className="shrink-0 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 sm:px-3 sm:py-1.5 sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Üretim ekranı
          </Link>
        </div>
      </header>
      <iframe
        key={iframeSrc}
        title={tabs.find((x) => x.id === active)?.label ?? "TV"}
        src={iframeSrc}
        allow="fullscreen; screen-wake-lock"
        className="min-h-0 min-w-0 w-full flex-1 border-0 bg-slate-100"
      />
      {shellFs ? (
        <button
          type="button"
          onPointerDown={startHold}
          onPointerUp={stopHold}
          onPointerLeave={stopHold}
          onPointerCancel={stopHold}
          className="fixed bottom-3 right-3 z-[120] flex h-14 w-14 items-center justify-center rounded-full border border-white/20 bg-slate-950/35 text-[10px] font-bold leading-tight text-white/80 backdrop-blur-sm"
          aria-label="Tam ekrandan çıkmak için basılı tutun"
          title="Çıkmak için basılı tutun"
        >
          <span
            className="absolute inset-0 rounded-full"
            style={{
              background: `conic-gradient(rgba(255,255,255,0.85) ${holdPct}%, transparent ${holdPct}%)`,
            }}
          />
          <span className="relative px-1 text-center">Basılı tut</span>
        </button>
      ) : null}
      {resumeFs ? (
        <button
          type="button"
          onClick={enterFullscreen}
          className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/80 px-6 text-center text-white"
        >
          <span className="max-w-xl">
            <span className="block text-3xl font-black">Ekran açık kalsın</span>
            <span className="mt-3 block text-lg text-white/80">Tam ekrana dönmek için dokunun</span>
          </span>
        </button>
      ) : null}
    </div>
  );
}
