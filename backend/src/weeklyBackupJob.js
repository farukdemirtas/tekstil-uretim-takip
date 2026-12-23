import cron from "node-cron";
import { listWeeklyBackups, saveWeeklyBackup } from "./databaseBackup.js";

const TZ = "Europe/Istanbul";
/** Pazar gecesi 23:00, İstanbul. */
const CRON_EXPR = "0 23 * * 0";

let running = false;
let started = false;

function istanbulParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return {
    iso: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: get("weekday"),
    hour: Number(get("hour")),
  };
}

function addDaysIso(iso, delta) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

/** Yedek alınması gereken en son pazar. Pazar 23:00'ten önce bir önceki pazar. */
export function dueSundayIso(date = new Date()) {
  const { iso, weekday, hour } = istanbulParts(date);
  const order = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const wd = order[weekday] ?? 0;
  if (wd === 0 && hour >= 23) return iso;
  const back = wd === 0 ? 7 : wd;
  return addDaysIso(iso, -back);
}

export async function runWeeklyBackupIfDue(reason = "zamanlayici") {
  if (running) return { skipped: true, message: "Yedek zaten çalışıyor" };
  const sundayIso = dueSundayIso();
  const existing = listWeeklyBackups().some((b) => b.sundayIso === sundayIso);
  if (existing) return { skipped: true, sundayIso, message: "Bu pazarın yedeği zaten var" };

  running = true;
  try {
    const result = await saveWeeklyBackup(sundayIso);
    // eslint-disable-next-line no-console
    console.log(
      `[haftalik-yedek] ${reason}: ${result.fileName} (${result.bytes} bayt)` +
        (result.removed.length ? `; silinen: ${result.removed.join(", ")}` : "")
    );
    return { skipped: false, ...result };
  } finally {
    running = false;
  }
}

export function scheduleWeeklyBackupJob() {
  if (started) return;
  started = true;
  cron.schedule(
    CRON_EXPR,
    () => {
      void runWeeklyBackupIfDue("pazar-gecesi").catch((e) => {
        // eslint-disable-next-line no-console
        console.error("[haftalik-yedek]", e?.message || e);
      });
    },
    { timezone: TZ }
  );
  void runWeeklyBackupIfDue("acilis").catch((e) => {
    // eslint-disable-next-line no-console
    console.error("[haftalik-yedek] açılış:", e?.message || e);
  });
}
