"use client";

import { useI18n } from "@/components/I18nProvider";

type LandingPageProps = {
  onLogin: () => void;
};

const FLOW = [
  { title: "landing.flow1Title", body: "landing.flow1Body" },
  { title: "landing.flow2Title", body: "landing.flow2Body" },
  { title: "landing.flow3Title", body: "landing.flow3Body" },
  { title: "landing.flow4Title", body: "landing.flow4Body" },
] as const;

const SECTIONS = [
  { title: "landing.productionTitle", body: "landing.productionBody", more: "landing.productionBody2" },
  { title: "landing.extraTitle", body: "landing.extraBody", more: "landing.extraBody2" },
  { title: "landing.targetTitle", body: "landing.targetBody", more: "landing.targetBody2" },
  { title: "landing.screensTitle", body: "landing.screensBody", more: "landing.screensBody2" },
  { title: "landing.analysisTitle", body: "landing.analysisBody", more: "landing.analysisBody2" },
  { title: "landing.controlTitle", body: "landing.controlBody", more: "landing.controlBody2" },
  { title: "landing.peopleTitle", body: "landing.peopleBody", more: "landing.peopleBody2" },
] as const;

function Logo() {
  return (
    <img
      src="/logo.png"
      alt="Yeşil İmaj Tekstil"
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

export default function LandingPage({ onLogin }: LandingPageProps) {
  const { t } = useI18n();

  return (
    <div className="relative min-h-screen bg-slate-950 text-white">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[42rem] bg-[radial-gradient(ellipse_120%_80%_at_50%_-10%,rgba(20,184,166,0.32),transparent)]"
        aria-hidden
      />
      <div className="pointer-events-none absolute -left-32 top-40 h-96 w-96 rounded-full bg-teal-500/15 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -right-24 top-[70rem] h-96 w-96 rounded-full bg-emerald-600/10 blur-3xl" aria-hidden />

      <header className="sticky top-0 z-20 border-b border-white/10 bg-slate-950/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Logo />
            <div>
              <p className="text-sm font-bold tracking-tight">{t("app.name")}</p>
              <p className="text-[11px] font-medium uppercase tracking-widest text-teal-300">{t("landing.kicker")}</p>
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

      <main className="relative z-10 mx-auto max-w-5xl px-4 pb-16 sm:px-6">
        <section className="py-14 sm:py-20">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-teal-300">{t("app.productionSystem")}</p>
          <h1 className="mt-4 max-w-3xl text-3xl font-black leading-tight tracking-tight sm:text-5xl">{t("landing.title")}</h1>
          <div className="mt-6 max-w-3xl space-y-4 text-base leading-relaxed text-slate-300 sm:text-lg">
            <p>{t("landing.lead")}</p>
            <p>{t("landing.lead2")}</p>
          </div>
          <button
            type="button"
            onClick={onLogin}
            className="mt-8 rounded-2xl bg-white px-6 py-3 text-base font-bold text-slate-950 shadow-xl transition hover:bg-teal-50"
          >
            {t("landing.login")}
          </button>
        </section>

        <section className="border-t border-white/10 py-14">
          <h2 className="text-2xl font-black tracking-tight sm:text-3xl">{t("landing.flowTitle")}</h2>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-slate-300">{t("landing.flowIntro")}</p>
          <ol className="mt-8 space-y-4">
            {FLOW.map((step, index) => (
              <li key={step.title} className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 sm:p-6">
                <div className="flex gap-4">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-500 text-sm font-black text-slate-950">
                    {index + 1}
                  </span>
                  <div>
                    <h3 className="text-lg font-bold">{t(step.title)}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-slate-300 sm:text-base">{t(step.body)}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <div className="space-y-0">
          {SECTIONS.map((section) => (
            <section key={section.title} className="border-t border-white/10 py-12">
              <h2 className="text-2xl font-black tracking-tight">{t(section.title)}</h2>
              <div className="mt-4 max-w-3xl space-y-4 text-sm leading-relaxed text-slate-300 sm:text-base">
                <p>{t(section.body)}</p>
                <p>{t(section.more)}</p>
              </div>
            </section>
          ))}
        </div>

        <section className="mt-4 rounded-3xl border border-teal-400/30 bg-teal-500/10 px-6 py-10 sm:px-10">
          <h2 className="text-2xl font-black tracking-tight">{t("landing.closingTitle")}</h2>
          <p className="mt-4 max-w-3xl text-base leading-relaxed text-slate-200">{t("landing.closingBody")}</p>
          <button
            type="button"
            onClick={onLogin}
            className="mt-6 rounded-2xl bg-teal-500 px-6 py-3 text-base font-bold text-slate-950 transition hover:bg-teal-400"
          >
            {t("landing.login")}
          </button>
        </section>

        <footer className="mt-10 border-t border-white/10 py-6 text-sm text-slate-400">{t("landing.footer")}</footer>
      </main>
    </div>
  );
}
