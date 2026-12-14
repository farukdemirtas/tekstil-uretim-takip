"use client";

import { useI18n } from "@/components/I18nProvider";

type LandingPageProps = {
  onLogin: () => void;
};

const HOURS = ["09:00", "10:00", "11:15", "13:00", "15:45", "18:30"];
const ROWS = [
  { name: "Hat A", values: [42, 38, 40, 36, 44, 28] },
  { name: "Hat B", values: [35, 41, 33, 39, 37, 22] },
  { name: "Bitim", values: [18, 22, 20, 24, 19, 14] },
];

function Logo() {
  return (
    <img
      src="/logo.png"
      alt=""
      width={48}
      height={48}
      className="h-12 w-12 rounded-xl bg-white object-contain p-1"
      onError={(e) => {
        const el = e.currentTarget;
        if (el.dataset.fallback === "1") return;
        el.dataset.fallback = "1";
        el.src = "/logo.svg";
      }}
    />
  );
}

function Frame({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="overflow-hidden rounded-3xl border border-slate-200 shadow-xl shadow-slate-200/80 dark:border-white/10 dark:shadow-black/40">
      <img src={src} alt={alt} className="h-full w-full object-cover" />
    </div>
  );
}

function HourBoard() {
  return (
    <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl shadow-slate-200/70 dark:border-white/10 dark:bg-slate-900/80 dark:shadow-black/40">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-white/10">
        <span className="text-xs font-bold uppercase tracking-widest text-teal-700 dark:text-teal-300">09:00 — 18:30</span>
        <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-semibold text-teal-800 dark:bg-teal-500/20 dark:text-teal-200">adet</span>
      </div>
      <div className="overflow-x-auto p-3">
        <table className="w-full min-w-[28rem] border-collapse text-left text-xs">
          <thead>
            <tr className="text-slate-500 dark:text-slate-400">
              <th className="px-2 py-2 font-semibold"> </th>
              {HOURS.map((hour) => (
                <th key={hour} className="px-2 py-2 text-center font-semibold">
                  {hour}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.name} className="border-t border-slate-100 dark:border-white/5">
                <td className="px-2 py-2 font-semibold text-slate-800 dark:text-slate-200">{row.name}</td>
                {row.values.map((value, index) => (
                  <td key={HOURS[index]} className="px-1 py-2 text-center">
                    <span className="inline-flex min-w-9 justify-center rounded-lg bg-slate-100 px-2 py-1 tabular-nums text-slate-900 dark:bg-white/10 dark:text-slate-100">
                      {value}
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ProgressBoard() {
  const stages = [
    { label: "Sağ ön", pct: 86 },
    { label: "Yaka", pct: 74 },
    { label: "Arka", pct: 61 },
    { label: "Bitim", pct: 48 },
  ];
  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-200/70 dark:border-white/10 dark:bg-slate-900/80 dark:shadow-black/40">
      <p className="text-xs font-bold uppercase tracking-widest text-teal-700 dark:text-teal-300">Genel ilerleme</p>
      <p className="mt-2 text-4xl font-black tabular-nums text-slate-900 dark:text-white">
        2.480 <span className="text-lg font-semibold text-slate-400">/ 4.200</span>
      </p>
      <div className="mt-5 space-y-3">
        {stages.map((stage) => (
          <div key={stage.label}>
            <div className="mb-1 flex justify-between text-xs text-slate-600 dark:text-slate-300">
              <span>{stage.label}</span>
              <span className="tabular-nums">{stage.pct}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
              <div className="h-full rounded-full bg-teal-400" style={{ width: `${stage.pct}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function LandingPage({ onLogin }: LandingPageProps) {
  const { t } = useI18n();

  return (
    <div className="relative min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-white">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[48rem] bg-[radial-gradient(ellipse_90%_60%_at_70%_-10%,rgba(20,184,166,0.28),transparent)]"
        aria-hidden
      />

      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/85 backdrop-blur-md dark:border-white/10 dark:bg-slate-950/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Logo />
            <div>
              <p className="text-sm font-bold tracking-tight">{t("app.name")}</p>
              <p className="text-[11px] font-medium uppercase tracking-widest text-teal-700 dark:text-teal-300">{t("landing.kicker")}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogin}
            className="rounded-xl bg-teal-500 px-4 py-2 text-sm font-bold text-slate-950 shadow-lg shadow-teal-900/40 transition hover:bg-teal-400"
          >
            {t("landing.login")}
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-4 pb-16 sm:px-6">
        <section className="grid items-center gap-10 py-12 lg:grid-cols-2 lg:py-16">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-teal-700 dark:text-teal-300">{t("app.productionSystem")}</p>
            <h1 className="mt-4 text-3xl font-black leading-tight tracking-tight sm:text-5xl">{t("landing.title")}</h1>
            <div className="mt-6 space-y-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              <p>{t("landing.lead")}</p>
              <p>{t("landing.lead2")}</p>
            </div>
            <button
              type="button"
              onClick={onLogin}
              className="mt-8 rounded-2xl bg-teal-600 px-6 py-3 text-base font-bold text-white shadow-xl transition hover:bg-teal-500"
            >
              {t("landing.login")}
            </button>
          </div>
          <Frame src="/landing/hero.jpg" alt={t("landing.title")} />
        </section>

        <section className="border-t border-slate-200 dark:border-white/10 py-14">
          <h2 className="text-2xl font-black tracking-tight sm:text-3xl">{t("landing.flowTitle")}</h2>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-slate-600 dark:text-slate-300">{t("landing.flowIntro")}</p>
          <div className="mt-8 grid gap-5 lg:grid-cols-3">
            <article className="flex flex-col rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none p-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-500 text-sm font-black text-slate-950">1</span>
              <h3 className="mt-4 text-lg font-bold">{t("landing.flow1Title")}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{t("landing.flow1Body")}</p>
              <ul className="mt-5 space-y-2 text-sm">
                {["Dikim hattı", "Yaka hazırlık", "Bitim"].map((name) => (
                  <li key={name} className="flex items-center justify-between rounded-xl bg-slate-100 px-3 py-2 dark:bg-white/5">
                    <span>{name}</span>
                    <span className="text-xs font-semibold text-teal-700 dark:text-teal-300">kadroda</span>
                  </li>
                ))}
              </ul>
            </article>
            <article className="flex flex-col rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none p-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-500 text-sm font-black text-slate-950">2</span>
              <h3 className="mt-4 text-lg font-bold">{t("landing.flow2Title")}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{t("landing.flow2Body")}</p>
              <div className="mt-5 grid grid-cols-3 gap-2">
                {HOURS.map((hour, index) => (
                  <div key={hour} className="rounded-xl bg-slate-100 px-2 py-2 text-center dark:bg-white/5">
                    <p className="text-[10px] font-semibold text-slate-400">{hour}</p>
                    <p className="mt-1 text-sm font-black tabular-nums">{ROWS[0].values[index]}</p>
                  </div>
                ))}
              </div>
            </article>
            <article className="flex flex-col rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none p-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-500 text-sm font-black text-slate-950">3</span>
              <h3 className="mt-4 text-lg font-bold">{t("landing.flow4Title")}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{t("landing.flow4Body")}</p>
              <div className="mt-5">
                <ProgressBoard />
              </div>
            </article>
          </div>
        </section>

        <section className="grid items-center gap-8 border-t border-slate-200 dark:border-white/10 py-14 lg:grid-cols-2">
          <HourBoard />
          <div>
            <h2 className="text-2xl font-black tracking-tight">{t("landing.productionTitle")}</h2>
            <div className="mt-4 space-y-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              <p>{t("landing.productionBody")}</p>
              <p>{t("landing.productionBody2")}</p>
            </div>
          </div>
        </section>

        <section className="grid items-center gap-8 border-t border-slate-200 dark:border-white/10 py-14 lg:grid-cols-2">
          <div>
            <h2 className="text-2xl font-black tracking-tight">{t("landing.targetTitle")}</h2>
            <div className="mt-4 space-y-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              <p>{t("landing.targetBody")}</p>
              <p>{t("landing.targetBody2")}</p>
            </div>
          </div>
          <div className="space-y-4">
            <ProgressBoard />
            <Frame src="/landing/pack.jpg" alt={t("landing.targetTitle")} />
          </div>
        </section>

        <section className="grid items-center gap-8 border-t border-slate-200 dark:border-white/10 py-14 lg:grid-cols-2">
          <Frame src="/landing/screen.jpg" alt={t("landing.screensTitle")} />
          <div>
            <h2 className="text-2xl font-black tracking-tight">{t("landing.screensTitle")}</h2>
            <div className="mt-4 space-y-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              <p>{t("landing.screensBody")}</p>
              <p>{t("landing.screensBody2")}</p>
            </div>
          </div>
        </section>

        <section className="grid items-center gap-8 border-t border-slate-200 dark:border-white/10 py-14 lg:grid-cols-2">
          <div>
            <h2 className="text-2xl font-black tracking-tight">{t("landing.analysisTitle")}</h2>
            <div className="mt-4 space-y-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              <p>{t("landing.analysisBody")}</p>
              <p>{t("landing.analysisBody2")}</p>
            </div>
          </div>
          <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-900/80">
            <p className="text-xs font-bold uppercase tracking-widest text-teal-700 dark:text-teal-300">{t("landing.analysisTitle")}</p>
            <div className="mt-6 flex h-48 items-end gap-3">
              {[46, 62, 58, 74, 69, 88, 81].map((height) => (
                <div key={height} className="flex-1 rounded-t-lg bg-gradient-to-t from-teal-700 to-teal-300" style={{ height: `${height}%` }} />
              ))}
            </div>
            <div className="mt-3 flex justify-between text-[11px] text-slate-400">
              <span>Pzt</span>
              <span>Sal</span>
              <span>Çar</span>
              <span>Per</span>
              <span>Cum</span>
              <span>Pzt</span>
              <span>Sal</span>
            </div>
          </div>
        </section>

        <section className="grid items-center gap-8 border-t border-slate-200 dark:border-white/10 py-14 lg:grid-cols-2">
          <Frame src="/landing/inspect.jpg" alt={t("landing.controlTitle")} />
          <div>
            <h2 className="text-2xl font-black tracking-tight">{t("landing.controlTitle")}</h2>
            <div className="mt-4 space-y-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              <p>{t("landing.controlBody")}</p>
              <p>{t("landing.controlBody2")}</p>
            </div>
          </div>
        </section>

        <section className="mt-4 overflow-hidden rounded-3xl border border-teal-200 bg-teal-50 lg:grid lg:grid-cols-[1.2fr_0.8fr] dark:border-teal-400/30 dark:bg-teal-500/10">
          <div className="px-6 py-10 sm:px-10">
            <h2 className="text-2xl font-black tracking-tight">{t("landing.closingTitle")}</h2>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-700 dark:text-slate-200">{t("landing.closingBody")}</p>
            <button
              type="button"
              onClick={onLogin}
              className="mt-6 rounded-2xl bg-teal-500 px-6 py-3 text-base font-bold text-slate-950 transition hover:bg-teal-400"
            >
              {t("landing.login")}
            </button>
          </div>
          <img src="/landing/hero.jpg" alt="" className="hidden h-full w-full object-cover lg:block" />
        </section>

        <footer className="mt-10 border-t border-slate-200 py-6 text-sm text-slate-500 dark:border-white/10 dark:text-slate-400">{t("landing.footer")}</footer>
      </main>
    </div>
  );
}
