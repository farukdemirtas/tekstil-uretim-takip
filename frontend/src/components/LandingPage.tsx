"use client";

import { useI18n } from "@/components/I18nProvider";

type LandingPageProps = {
  onLogin: () => void;
};

const FEATURES = [
  { title: "landing.productionTitle", body: "landing.productionBody" },
  { title: "landing.targetTitle", body: "landing.targetBody" },
  { title: "landing.screensTitle", body: "landing.screensBody" },
  { title: "landing.analysisTitle", body: "landing.analysisBody" },
  { title: "landing.controlTitle", body: "landing.controlBody" },
] as const;

export default function LandingPage({ onLogin }: LandingPageProps) {
  const { t } = useI18n();

  return (
    <div className="relative min-h-screen overflow-hidden bg-slate-950 text-white">
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_120%_80%_at_50%_-20%,rgba(20,184,166,0.35),transparent)]"
        aria-hidden
      />
      <div className="pointer-events-none absolute -left-32 top-24 h-96 w-96 rounded-full bg-teal-500/20 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -right-24 bottom-0 h-96 w-96 rounded-full bg-emerald-600/15 blur-3xl" aria-hidden />

      <div className="relative z-10 mx-auto flex min-h-screen max-w-5xl flex-col px-4 py-8 sm:px-6 sm:py-12">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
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
        </header>

        <section className="flex flex-1 flex-col justify-center py-14 sm:py-20">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-teal-300">{t("app.productionSystem")}</p>
          <h1 className="mt-4 max-w-3xl text-3xl font-black leading-tight tracking-tight sm:text-5xl">
            {t("landing.title")}
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">{t("landing.lead")}</p>
          <div className="mt-8">
            <button
              type="button"
              onClick={onLogin}
              className="rounded-2xl bg-white px-6 py-3 text-base font-bold text-slate-950 shadow-xl transition hover:bg-teal-50"
            >
              {t("landing.login")}
            </button>
          </div>
        </section>

        <section className="pb-10">
          <h2 className="text-sm font-bold uppercase tracking-[0.18em] text-teal-300">{t("landing.featuresTitle")}</h2>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((item) => (
              <article
                key={item.title}
                className="rounded-2xl border border-white/10 bg-white/[0.06] p-5 backdrop-blur-sm"
              >
                <h3 className="text-base font-bold text-white">{t(item.title)}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">{t(item.body)}</p>
              </article>
            ))}
          </div>
        </section>

        <footer className="border-t border-white/10 py-6 text-sm text-slate-400">{t("landing.footer")}</footer>
      </div>
    </div>
  );
}
