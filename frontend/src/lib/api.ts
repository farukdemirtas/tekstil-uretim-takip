import {
  AppPermissions,
  DailyTrendPoint,
  HourFilter,
  ProductionRow,
  Team,
  TopWorkerAnalytics,
  User,
  Worker,
  WorkerDailyAnalytics,
  WorkerProductionDayDetail,
} from "./types";
import { clearStoredPermissions } from "./permissions";
import { notifyEkranRefresh } from "./ekranRefresh";
import type { TakipsanStatus, UtuPaketAnalytics, UtuPaketDayPayload } from "./utuPaket";
import { normalizeUtuPaketPayload } from "./utuPaket";

/**
 * Geliştirme: tarayıcıda her zaman `/api` — `next.config` rewrite ile backend (varsayılan 127.0.0.1:4000).
 * Böylece `.env.local` içindeki `NEXT_PUBLIC_API_BASE_URL` localhost çakışmasına takılmaz.
 * Canlıda API ayrı origin’deyse `NEXT_PUBLIC_API_BASE_URL` production build’de kullanılır.
 */
function apiBase(): string {
  const fromEnv = process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "");

  if (typeof window !== "undefined") {
    return "/api";
  }

  if (fromEnv) return fromEnv;
  return "http://127.0.0.1:4000/api";
}

/** Büyük SQL yedek yükleme — dev'de Next proxy 10MB sınırını atlamak için doğrudan backend */
function adminDatabaseApiBase(): string {
  if (typeof window !== "undefined" && process.env.NODE_ENV === "development") {
    const backend = process.env.NEXT_PUBLIC_BACKEND_DEV_URL?.replace(/\/$/, "") ?? "http://127.0.0.1:4000";
    return `${backend}/api`;
  }
  return apiBase();
}

let authToken = "";

export function setAuthToken(token: string) {
  authToken = token;
}

function authHeaders(): Record<string, string> {
  return authToken ? { "x-auth-token": authToken } : {};
}

/** 401 gelince oturumu kapat ve login sayfasına yönlendir */
function handleUnauthorized() {
  authToken = "";
  if (typeof window !== "undefined") {
    window.localStorage.removeItem("auth_token");
    window.localStorage.removeItem("auth_user");
    window.localStorage.removeItem("auth_role");
    clearStoredPermissions();
    window.location.href = "/";
  }
}

/** Ortak fetch yardımcısı — 401'i merkezi olarak yönetir */
async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      msg.toLowerCase().includes("fetch")
        ? "Sunucuya bağlanılamadı. Ağ veya API adresini kontrol edin."
        : `Sunucuya bağlanılamadı: ${msg}`,
    );
  }
  if (res.status === 401) {
    handleUnauthorized();
    throw new Error("Oturum süresi doldu. Lütfen tekrar giriş yapın.");
  }
  return res;
}

export async function login(payload: {
  username: string;
  password: string;
}): Promise<{ token: string; username: string; role: string; permissions?: AppPermissions }> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(
      "Sunucuya bağlanılamadı. Backend’in çalıştığından emin olun (npm run dev, port 4000)."
    );
  }
  const data = (await response.json().catch(() => ({}))) as { message?: string };
  if (!response.ok) {
    throw new Error(
      typeof data.message === "string" && data.message.trim()
        ? data.message
        : `Giriş başarısız (${response.status})`
    );
  }
  return data as { token: string; username: string; role: string; permissions?: AppPermissions };
}

export async function consumeSsoTicket(ticket: string): Promise<{
  token: string;
  username: string;
  role: string;
  permissions?: AppPermissions;
}> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}/auth/sso-consume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
  } catch {
    throw new Error("SSO oturumu alınamadı");
  }
  const data = (await response.json().catch(() => ({}))) as { message?: string };
  if (!response.ok) {
    throw new Error(typeof data.message === "string" ? data.message : "SSO oturumu geçersiz");
  }
  return data as { token: string; username: string; role: string; permissions?: AppPermissions };
}

export async function getWorkerNames(): Promise<{ id: number; name: string }[]> {
  const res = await apiFetch(`${apiBase()}/worker-names`, { cache: "no-store", headers: authHeaders() });
  if (!res.ok) throw new Error("İsim listesi alınamadı");
  return res.json();
}

export async function addWorkerName(name: string): Promise<{ id: number; name: string }> {
  const res = await apiFetch(`${apiBase()}/worker-names`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ name })
  });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error((d as {message?:string}).message ?? "Eklenemedi"); }
  return res.json();
}

export async function updateWorkerName(id: number, name: string): Promise<void> {
  const res = await apiFetch(`${apiBase()}/worker-names/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ name })
  });
  if (!res.ok) throw new Error("Güncellenemedi");
}

export async function deleteWorkerName(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/worker-names/${id}`, { method: "DELETE", headers: authHeaders() });
  if (!res.ok) throw new Error("Silinemedi");
}

export type BulkWorkerNamesResult = {
  inserted: number;
  skippedInvalid: number;
  duplicateSame: number;
};

export async function bulkInsertWorkerNames(names: string[]): Promise<BulkWorkerNamesResult> {
  const res = await apiFetch(`${apiBase()}/worker-names/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ names }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Toplu yükleme başarısız");
  }
  return res.json() as Promise<BulkWorkerNamesResult>;
}

export type PersonnelSyncResult = {
  currentListCount: number;
  added: string[];
  removedFromPool: string[];
  deactivatedWorkers: { id: number; name: string; team: string; process: string }[];
};

/**
 * Excel'den yüklenen listeyi güncel/aktif personel listesi olarak kabul edip senkronize eder.
 * dryRun=true: hiçbir değişiklik yapılmaz, yalnızca önizleme döner.
 * dryRun=false: isim havuzu ve aktif çalışan listeleri buna göre güncellenir (soft-delete; geçmiş veriler silinmez).
 */
export async function syncCurrentPersonnelList(
  names: string[],
  opts: { dryRun?: boolean } = {}
): Promise<PersonnelSyncResult> {
  const res = await apiFetch(`${apiBase()}/worker-names/sync-current-list`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ names, dryRun: !!opts.dryRun }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Senkronizasyon başarısız");
  }
  return res.json() as Promise<PersonnelSyncResult>;
}

export type PersonnelBirthdayRow = {
  id: number;
  firstName: string;
  lastName: string;
  birthDate: string;
};

export async function getPersonnelBirthdays(): Promise<PersonnelBirthdayRow[]> {
  const res = await apiFetch(`${apiBase()}/personnel-birthdays`, { cache: "no-store", headers: authHeaders() });
  if (!res.ok) throw new Error("Doğum günü listesi alınamadı");
  return res.json();
}

export async function getPersonnelBirthdaysToday(): Promise<PersonnelBirthdayRow[]> {
  const res = await apiFetch(`${apiBase()}/personnel-birthdays/today`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Bugünkü doğum günleri alınamadı");
  return res.json();
}

export async function addPersonnelBirthday(body: {
  firstName: string;
  lastName: string;
  birthDate: string;
}): Promise<PersonnelBirthdayRow & { updated?: boolean }> {
  const res = await apiFetch(`${apiBase()}/personnel-birthdays`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d as { message?: string }).message ?? "Eklenemedi");
  return d as PersonnelBirthdayRow & { updated?: boolean };
}

export async function updatePersonnelBirthday(
  id: number,
  body: { firstName: string; lastName: string; birthDate: string }
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/personnel-birthdays/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("Güncellenemedi");
}

export async function deletePersonnelBirthday(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/personnel-birthdays/${id}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Silinemedi");
}

export type BulkPersonnelBirthdaysResult = {
  inserted: number;
  skippedInvalid: number;
  duplicateSame: number;
  updated: number;
  deleted?: number;
};

export async function bulkInsertPersonnelBirthdays(
  rows: { firstName: string; lastName: string; birthDate: string }[],
  options?: { replaceAll?: boolean }
): Promise<BulkPersonnelBirthdaysResult> {
  const res = await apiFetch(`${apiBase()}/personnel-birthdays/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ rows, replaceAll: options?.replaceAll === true }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d as { message?: string }).message ?? "Toplu aktarım başarısız");
  return d as BulkPersonnelBirthdaysResult;
}

export async function getWorkers(): Promise<Worker[]> {
  const response = await apiFetch(`${apiBase()}/workers`, { cache: "no-store", headers: authHeaders() });
  if (!response.ok) throw new Error("Çalışanlar alınamadı");
  return response.json();
}

/** Analiz sayfaları: aktif personel + üretim kaydı olan pasif kayıtlar (x-auth-token gerekir) */
export async function getWorkersForAnalytics(): Promise<Worker[]> {
  const response = await apiFetch(`${apiBase()}/workers/for-analysis`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Çalışan listesi alınamadı");
  return response.json();
}

export type TeamRow = { id: number; code: string; label: string; sort_order: number };
export type ProcessRow = { id: number; name: string; sort_order: number };

export async function getTeams(): Promise<TeamRow[]> {
  const res = await apiFetch(`${apiBase()}/teams`, { cache: "no-store", headers: authHeaders() });
  if (!res.ok) throw new Error("Bölümler alınamadı");
  return res.json();
}

export async function getProcesses(): Promise<ProcessRow[]> {
  const res = await apiFetch(`${apiBase()}/processes`, { cache: "no-store", headers: authHeaders() });
  if (!res.ok) throw new Error("Prosesler alınamadı");
  return res.json();
}

export async function addTeamApi(body: { label: string }): Promise<TeamRow> {
  const res = await apiFetch(`${apiBase()}/teams`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d as { message?: string }).message ?? "Bölüm eklenemedi");
  return d as TeamRow;
}

export async function updateTeamApi(id: number, body: { label?: string; sort_order?: number }): Promise<void> {
  const res = await apiFetch(`${apiBase()}/teams/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error((d as { message?: string }).message ?? "Güncellenemedi");
  }
}

export async function deleteTeamApi(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/teams/${id}`, { method: "DELETE", headers: authHeaders() });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error((d as { message?: string }).message ?? "Silinemedi");
  }
}

export async function addProcessApi(body: { name: string }): Promise<ProcessRow> {
  const res = await apiFetch(`${apiBase()}/processes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d as { message?: string }).message ?? "Proses eklenemedi");
  return d as ProcessRow;
}

export async function updateProcessApi(id: number, body: { name?: string; sort_order?: number }): Promise<void> {
  const res = await apiFetch(`${apiBase()}/processes/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error((d as { message?: string }).message ?? "Güncellenemedi");
  }
}

export async function deleteProcessApi(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/processes/${id}`, { method: "DELETE", headers: authHeaders() });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error((d as { message?: string }).message ?? "Silinemedi");
  }
}

export async function addWorker(payload: { name: string; team: Team; process: string; addedDate?: string }): Promise<Worker> {
  const response = await apiFetch(`${apiBase()}/workers`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Çalışan eklenemedi");
  return response.json();
}

export async function updateWorker(workerId: number, payload: { process?: string; team?: string }): Promise<void> {
  const response = await apiFetch(`${apiBase()}/workers/${workerId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Çalışan güncellenemedi");
}

export async function removeWorker(workerId: number, date: string): Promise<void> {
  const response = await apiFetch(`${apiBase()}/workers/${workerId}?date=${encodeURIComponent(date)}`, {
    method: "DELETE",
    headers: { ...authHeaders() }
  });
  if (!response.ok) throw new Error("Çalışan silinemedi");
}

/** Seçili günde yalnızca listeden gizlenenler (sahada yok). */
export async function getRosterHiddenForDay(date: string): Promise<Array<{ workerId: number; name: string }>> {
  const q = new URLSearchParams({ date }).toString();
  const response = await apiFetch(`${apiBase()}/workers/roster-hidden?${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Gizli personel listesi alınamadı");
  const raw = (await response.json()) as unknown;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((row) => {
      const o = row as Record<string, unknown>;
      const workerId = Number(o.workerId ?? o.worker_id);
      const name = o.name != null ? String(o.name) : "";
      if (!Number.isFinite(workerId) || workerId <= 0) return null;
      return { workerId, name };
    })
    .filter((x): x is { workerId: number; name: string } => x != null);
}

/** Yalnızca bu takvim günü için listede gösterme (üretim kaydı silinmez). */
export async function hideWorkerForCalendarDay(workerId: number, date: string): Promise<void> {
  const response = await apiFetch(`${apiBase()}/workers/${workerId}/hide-for-day`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ date }),
  });
  if (!response.ok) throw new Error("Bu gün için gizlenemedi");
}

export async function unhideWorkerForCalendarDay(workerId: number, date: string): Promise<void> {
  const q = new URLSearchParams({ date }).toString();
  const response = await apiFetch(`${apiBase()}/workers/${workerId}/hide-for-day?${q}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Listeye geri alınamadı");
}

/** Toplu listeden kaldır: `only_day` = yalnızca o tarih; `from_day` = o tarih ve sonrası (soft delete). */
/** Yalnızca admin: seçili gündeki listeyi bitiş tarihine kadar hafta içi günlere aktarır (kaynak günün üretim rakamları + sahada yok kaldır). */
export async function copyRosterToFutureDates(
  sourceDate: string,
  endDate: string
): Promise<{
  workers: number;
  weekdayCount: number;
  entriesTouched: number;
  hidesCleared: number;
  /** YYYY-MM-DD: verinin yazıldığı hafta içi günler (kaynak gün yok) */
  targetDates?: string[];
}> {
  const response = await apiFetch(`${apiBase()}/workers/copy-roster-to-dates`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ sourceDate, endDate }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as { message?: string }).message ?? "Aktarım başarısız");
  }
  return data as {
    workers: number;
    weekdayCount: number;
    entriesTouched: number;
    hidesCleared: number;
    targetDates?: string[];
  };
}

export async function removeSelectedWorkersForDay(
  date: string,
  workerIds: number[],
  scope: "only_day" | "from_day" = "from_day"
): Promise<{ removed: number; scope: string }> {
  const response = await apiFetch(`${apiBase()}/workers/bulk-remove`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ date, workerIds, scope }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as { message?: string }).message ?? "Seçilen personel silinemedi");
  }
  return {
    removed: Number((data as { removed?: number }).removed) || 0,
    scope: String((data as { scope?: string }).scope || scope),
  };
}

export async function removeAllWorkersForDay(
  date: string,
  scope: "only_day" | "from_day" = "from_day"
): Promise<{ removed: number; scope: string }> {
  const q = new URLSearchParams({ date, scope });
  const response = await apiFetch(`${apiBase()}/workers/for-day?${q}`, {
    method: "DELETE",
    headers: { ...authHeaders() },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as { message?: string }).message ?? "Personel silinemedi");
  }
  return {
    removed: Number((data as { removed?: number }).removed) || 0,
    scope: String((data as { scope?: string }).scope || scope),
  };
}

function parseProductionRow(raw: unknown): ProductionRow | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const workerId = Number(o.workerId);
  if (!Number.isFinite(workerId)) return null;
  const absentRaw = o.absentForDay ?? o.absentforday;
  const absentForDay =
    absentRaw === true ||
    absentRaw === 1 ||
    absentRaw === "1" ||
    String(absentRaw).toLowerCase() === "true";
  const z = (k: string) => Number(o[k]) || 0;
  return {
    workerId,
    name: o.name != null ? String(o.name) : "",
    team: o.team != null ? String(o.team) : "",
    process: o.process != null ? String(o.process) : "",
    t1000: z("t1000"),
    t1300: z("t1300"),
    t1600: z("t1600"),
    t1830: z("t1830"),
    h0900: z("h0900"),
    h1000: z("h1000"),
    h1115: z("h1115"),
    h1215: z("h1215"),
    h1300: z("h1300"),
    h1445: z("h1445"),
    h1545: z("h1545"),
    h1700: z("h1700"),
    h1830: z("h1830"),
    ekSayim: z("ekSayim"),
    ekT1000: z("ekT1000"),
    ekT1300: z("ekT1300"),
    ekT1600: z("ekT1600"),
    ekT1830: z("ekT1830"),
    ekH0900: z("ekH0900"),
    ekH1000: z("ekH1000"),
    ekH1115: z("ekH1115"),
    ekH1215: z("ekH1215"),
    ekH1300: z("ekH1300"),
    ekH1445: z("ekH1445"),
    ekH1545: z("ekH1545"),
    ekH1700: z("ekH1700"),
    ekH1830: z("ekH1830"),
    absentForDay: absentForDay || undefined,
    note: typeof o.note === "string" && o.note ? o.note : undefined,
  };
}

export async function getProduction(date: string): Promise<ProductionRow[]> {
  const response = await apiFetch(`${apiBase()}/production?date=${date}`, { cache: "no-store", headers: authHeaders() });
  if (!response.ok) throw new Error("Üretim verisi alınamadı");
  const raw = (await response.json()) as unknown;
  if (!Array.isArray(raw)) return [];
  return raw.map(parseProductionRow).filter((r): r is ProductionRow => r != null);
}

export type DayProductMeta = {
  productName: string;
  productModel: string;
  modelId: number | null;
  metaSource: "manual" | "hedef";
};

function parseDayProductMetaPayload(raw: unknown): DayProductMeta {
  if (!raw || typeof raw !== "object") {
    return { productName: "", productModel: "", modelId: null, metaSource: "manual" };
  }
  const o = raw as Record<string, unknown>;
  const mid = o.modelId;
  const modelId =
    mid != null && mid !== "" && Number.isFinite(Number(mid)) ? Number(mid) : null;
  const ms = o.metaSource === "hedef" ? "hedef" : "manual";
  return {
    productName: typeof o.productName === "string" ? o.productName : "",
    productModel: typeof o.productModel === "string" ? o.productModel : "",
    modelId,
    metaSource: ms,
  };
}

export async function getDayProductMeta(date: string): Promise<DayProductMeta> {
  const response = await apiFetch(`${apiBase()}/production/day-meta?date=${encodeURIComponent(date)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Gün ürün bilgisi alınamadı");
  const raw = await response.json();
  return parseDayProductMetaPayload(raw);
}

export async function saveDayProductMeta(payload: {
  date: string;
  productName: string;
  productModel: string;
  modelId?: number | null;
  metaSource?: "manual" | "hedef";
}): Promise<DayProductMeta> {
  const response = await apiFetch(`${apiBase()}/production/day-meta`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("Ürün bilgisi kaydedilemedi");
  const raw = await response.json();
  return parseDayProductMetaPayload(raw);
}

export async function saveWorkerNote(payload: {
  workerId: number;
  date: string;
  note: string;
}): Promise<void> {
  const response = await apiFetch(`${apiBase()}/production/note`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("Not kaydedilemedi");
}

// ─── İkinci model (production-b) API'si ────────────────────────────────────

export type SecondaryDayMeta = {
  secondaryModelId: number | null;
  modelInfo: { id: number; modelCode: string; productName: string } | null;
};

export async function getSecondaryDayMeta(date: string): Promise<SecondaryDayMeta> {
  const res = await apiFetch(`${apiBase()}/production-b/day-meta?date=${encodeURIComponent(date)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) return { secondaryModelId: null, modelInfo: null };
  const raw = (await res.json()) as Record<string, unknown>;
  const mid = raw.secondaryModelId;
  const secondaryModelId = mid != null && Number.isFinite(Number(mid)) ? Number(mid) : null;
  const mi = raw.modelInfo as Record<string, unknown> | null | undefined;
  const modelInfo = mi && mi.id != null
    ? { id: Number(mi.id), modelCode: String(mi.modelCode ?? ""), productName: String(mi.productName ?? "") }
    : null;
  return { secondaryModelId, modelInfo };
}

export async function setSecondaryDayMeta(date: string, secondaryModelId: number | null): Promise<void> {
  const res = await apiFetch(`${apiBase()}/production-b/day-meta`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ date, secondaryModelId }),
  });
  if (!res.ok) throw new Error("İkinci model ayarlanamadı");
}

export async function getSecondaryProduction(date: string, modelId: number): Promise<ProductionRow[]> {
  const res = await apiFetch(
    `${apiBase()}/production-b?date=${encodeURIComponent(date)}&modelId=${modelId}`,
    { cache: "no-store", headers: authHeaders() }
  );
  if (!res.ok) throw new Error("İkinci model verisi alınamadı");
  const raw = (await res.json()) as unknown;
  if (!Array.isArray(raw)) return [];
  return raw.map(parseProductionRow).filter((r): r is ProductionRow => r != null);
}

export async function saveSecondaryProduction(payload: {
  workerId: number;
  date: string;
  modelId: number;
  h0900?: number; h1000?: number; h1115?: number; h1215?: number;
  h1300?: number; h1445?: number; h1545?: number; h1700?: number; h1830?: number;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/production-b`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("İkinci model kaydedilemedi");
}

export async function saveSecondaryEkSayim(payload: {
  workerId: number; date: string; modelId: number; ekSayim: number;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/production-b/ek-sayim`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Ek sayım kaydedilemedi");
}

export async function saveSecondaryNote(payload: {
  workerId: number; date: string; modelId: number; note: string;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/production-b/note`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Not kaydedilemedi");
}

export async function addWorkerToSecondary(payload: {
  workerId: number; date: string; modelId: number;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/production-b/worker`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Personel eklenemedi");
}

export async function removeWorkerFromSecondary(payload: {
  workerId: number; date: string; modelId: number;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/production-b/worker`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Personel kaldırılamadı");
}

type SecondaryStageRow = { sortOrder: number; teamCode: string; processName: string; teamLabel: string; total: number };
export async function getSecondarySimpleTotals(
  date: string,
  modelId: number
): Promise<{ stages: SecondaryStageRow[]; dailySummaryStages: SecondaryStageRow[] }> {
  const res = await apiFetch(
    `${apiBase()}/production-b/stage-totals?date=${encodeURIComponent(date)}&modelId=${modelId}`,
    { cache: "no-store", headers: authHeaders() }
  );
  if (!res.ok) return { stages: [], dailySummaryStages: [] };
  const data = await res.json() as { stages?: SecondaryStageRow[]; dailySummaryStages?: SecondaryStageRow[] };
  return { stages: data.stages ?? [], dailySummaryStages: data.dailySummaryStages ?? [] };
}

export async function saveProduction(payload: {
  workerId: number;
  date: string;
  t1000: number;
  t1300: number;
  t1600: number;
  t1830: number;
  h0900: number;
  h1000: number;
  h1115: number;
  h1215: number;
  h1300: number;
  h1445: number;
  h1545: number;
  h1700: number;
  h1830: number;
}): Promise<void> {
  const response = await apiFetch(`${apiBase()}/production`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Üretim kaydedilemedi");
}

export async function saveEkSlots(payload: {
  workerId: number;
  date: string;
  slots: Record<string, number>;
  hours: Record<string, number>;
}): Promise<void> {
  const response = await apiFetch(`${apiBase()}/production/ek-slots`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("Ek giriş saatleri kaydedilemedi");
}

export async function saveEkSayim(payload: { workerId: number; date: string; ekSayim: number }): Promise<void> {
  const response = await apiFetch(`${apiBase()}/production/ek-sayim`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("Ek sayım kaydedilemedi");
}

export async function saveProductionBulk(payload: {
  date: string;
  entries: Array<{
    workerId: number;
    t1000: number;
    t1300: number;
    t1600: number;
    t1830: number;
    h0900: number;
    h1000: number;
    h1115: number;
    h1215: number;
    h1300: number;
    h1445: number;
    h1545: number;
    h1700: number;
    h1830: number;
  }>;
}): Promise<void> {
  const response = await apiFetch(`${apiBase()}/production/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Toplu kayıt başarısız");
}

/** API: /production/hedef-stage-totals — sıralı bölüm satırları (N adet) */
export type HedefStageLineDto = {
  sortOrder: number;
  teamCode: string;
  processName: string;
  teamLabel: string;
  total: number;
};

export type HedefStageTotalsDto = {
  stages: HedefStageLineDto[];
  dailySummaryStages: HedefStageLineDto[];
};

const ZERO_HEDEF: HedefStageTotalsDto = { stages: [], dailySummaryStages: [] };

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function parseStageLine(raw: unknown): HedefStageLineDto | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  return {
    sortOrder: num(o.sortOrder ?? o.sort_order),
    teamCode: String(o.teamCode ?? o.team_code ?? ""),
    processName: String(o.processName ?? o.process_name ?? ""),
    teamLabel: String(o.teamLabel ?? o.team_label ?? ""),
    total: num(o.total),
  };
}

/** API / proxy farklı anahtar döndürse veya sayı string gelse bile güvenli nesne */
export function parseHedefStageTotalsPayload(raw: unknown): HedefStageTotalsDto {
  if (!raw || typeof raw !== "object") return { ...ZERO_HEDEF };
  const o = raw as Record<string, unknown>;
  const stagesRaw = o.stages;
  if (Array.isArray(stagesRaw)) {
    const stages = stagesRaw.map(parseStageLine).filter((s): s is HedefStageLineDto => s != null);
    const dailyRaw = o.dailySummaryStages ?? o.daily_summary_stages;
    const dailySummaryStages = Array.isArray(dailyRaw)
      ? dailyRaw.map(parseStageLine).filter((s): s is HedefStageLineDto => s != null)
      : [];
    return { stages, dailySummaryStages };
  }
  // Eski API (5 sabit anahtar) — geriye dönük
  if ("SAG_ON" in o || "sag_on" in o) {
    const labels = ["Sağ ön", "Sol ön", "Yaka hazırlık", "Arka hazırlık", "Bitim"];
    const keys = ["SAG_ON", "SOL_ON", "YAKA_HAZIRLIK", "ARKA_HAZIRLIK", "BITIM"] as const;
    const alt = ["sag_on", "sol_on", "yaka", "arka", "bitim"] as const;
    return {
      stages: keys.map((k, i) => ({
        sortOrder: i,
        teamCode: "",
        processName: "",
        teamLabel: labels[i],
        total: num(o[k] ?? o[alt[i]]),
      })),
      dailySummaryStages: [],
    };
  }
  return { ...ZERO_HEDEF };
}

export function parseRangeStageTotalsPayload(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(o)) {
    const n = num(v);
    if (k) out[k] = n;
  }
  return out;
}

/** Tarih aralığında bölüm koduna göre üretim toplamları (tüm bölümler) */
export async function getRangeStageTotals(startDate: string, endDate: string): Promise<Record<string, number>> {
  const query = new URLSearchParams({ startDate, endDate }).toString();
  const response = await apiFetch(`${apiBase()}/production/range-totals?${query}`, {
    cache: "no-store",
    headers: authHeaders()
  });
  if (!response.ok) throw new Error("Tarih aralığı verisi alınamadı");
  const raw = await response.json().catch(() => ({}));
  return parseRangeStageTotalsPayload(raw);
}

/** Hedef Takip: proses bazlı aşama toplamları (modelId: Ayarlar’daki modele göre bölüm/proses bazı) */
export async function getHedefTakipStageTotals(
  startDate: string,
  endDate: string,
  modelId?: number | null
): Promise<HedefStageTotalsDto> {
  const q = new URLSearchParams({ startDate, endDate });
  if (modelId != null && Number.isFinite(modelId)) {
    q.set("modelId", String(modelId));
  }
  const response = await apiFetch(`${apiBase()}/production/hedef-stage-totals?${q.toString()}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Hedef takip verisi alınamadı");
  const raw = await response.json().catch(() => null);
  return parseHedefStageTotalsPayload(raw);
}

export type ProductModelListItem = {
  id: number;
  modelCode: string;
  productName: string;
  createdAt?: string;
  takipsanProductLabel?: string;
  takipsanOrderCode?: string;
  targetQuantity?: number;
  sessionStartDate?: string | null;
  utuPaketSessionStartDate?: string | null;
  secondaryConsignmentId?: string | null;
  primaryConsignmentId?: string | null;
  isTakipsanLinked?: boolean;
  productionFirstDate?: string | null;
  productionLastDate?: string | null;
  productionDayCount?: number;
  utuPaketFirstDate?: string | null;
  utuPaketLastDate?: string | null;
  utuPaketDayCount?: number;
};

/** arkaHalf: DB alanı adı; 1 ise o satırın üretim toplamı 0.5 ile çarpılır. */
export type ProductModelBaseline = {
  sortOrder: number;
  teamCode: string;
  processName: string;
  arkaHalf: number;
};

export type ProductModelDailySummaryProcess = {
  sortOrder: number;
  teamCode: string;
  processName: string;
  arkaHalf: number;
};

export type ProductModelDetail = ProductModelListItem & {
  baselines: ProductModelBaseline[];
  dailySummaryProcesses: ProductModelDailySummaryProcess[];
};

export type ModelSessionConflict = {
  productionDate: string;
  modelId: number;
  modelCode: string;
  productName: string;
};

export async function checkModelSessionConflicts(params: {
  modelId: number;
  startDate: string;
  endDate: string;
  scope: "production" | "utuPaket";
}): Promise<ModelSessionConflict[]> {
  const q = new URLSearchParams({
    startDate: params.startDate,
    endDate: params.endDate,
    scope: params.scope,
  }).toString();
  const res = await apiFetch(`${apiBase()}/product-models/${params.modelId}/session-conflicts?${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Çakışma kontrolü yapılamadı");
  }
  const data = (await res.json()) as { conflicts?: ModelSessionConflict[] };
  return Array.isArray(data.conflicts) ? data.conflicts : [];
}

export async function listProductModels(): Promise<ProductModelListItem[]> {
  const res = await apiFetch(`${apiBase()}/product-models`, { cache: "no-store", headers: authHeaders() });
  if (!res.ok) throw new Error("Modeller alınamadı");
  return res.json();
}

export async function getProductModel(id: number): Promise<ProductModelDetail> {
  const res = await apiFetch(`${apiBase()}/product-models/${id}`, { cache: "no-store", headers: authHeaders() });
  if (!res.ok) throw new Error("Model bulunamadı");
  return res.json();
}

export async function createProductModel(payload: {
  modelCode?: string;
  productName?: string;
  baselines: Array<{ teamCode: string; processName: string; arkaHalf?: number }>;
  dailySummaryProcesses?: Array<{ teamCode: string; processName: string; arkaHalf?: number }>;
  fromTakipsan?: boolean;
  takipsanProductLabel?: string;
  takipsanOrderCode?: string;
  targetQuantity?: number;
  sessionStartDate?: string | null;
  utuPaketSessionStartDate?: string | null;
  primaryConsignmentId?: string | null;
  secondaryConsignmentId?: string | null;
  requireBaselines?: boolean;
}): Promise<{ id: number; modelCode: string; productName: string; targetQuantity?: number }> {
  const res = await apiFetch(`${apiBase()}/product-models`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Model kaydedilemedi");
  }
  return res.json();
}

export async function updateProductModel(
  id: number,
  payload: {
    modelCode?: string;
    productName?: string;
    baselines: Array<{ teamCode: string; processName: string; arkaHalf?: number }>;
    dailySummaryProcesses?: Array<{ teamCode: string; processName: string; arkaHalf?: number }>;
    sessionStartDate?: string | null;
    utuPaketSessionStartDate?: string | null;
    targetQuantity?: number;
    primaryConsignmentId?: string | null;
    secondaryConsignmentId?: string | null;
    requireBaselines?: boolean;
  }
): Promise<{ id: number; modelCode: string; productName: string; sessionStartDate?: string | null; targetQuantity?: number }> {
  const res = await apiFetch(`${apiBase()}/product-models/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Model güncellenemedi");
  }
  return res.json();
}

export async function deleteProductModel(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/product-models/${id}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Model silinemedi");
}

/** Ekran5 paylaşımlı manuel hedef — okuma */
/** TV ekranları için yenileme sinyali — auth gerekmez */
export async function getEkranRefreshSignal(): Promise<string> {
  try {
    const res = await fetch(`${apiBase()}/ekran-refresh-signal`, { cache: "no-store" });
    if (!res.ok) return "0";
    const data = await res.json() as { signal: string };
    return data.signal ?? "0";
  } catch {
    return "0";
  }
}

/** EKRAN1 izin panosu slaytı açık mı (varsayılan: evet) */
export async function getEkran1IzinPanosuEnabled(): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase()}/ekran1/izin-panosu`, { cache: "no-store" });
    if (!res.ok) return true;
    const data = (await res.json()) as { enabled?: boolean };
    return data.enabled !== false;
  } catch {
    return true;
  }
}

export async function setEkran1IzinPanosuEnabled(enabled: boolean): Promise<boolean> {
  const res = await apiFetch(`${apiBase()}/ekran1/izin-panosu`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { message?: string }).message || "İzin panosu ayarı kaydedilemedi");
  }
  const data = (await res.json()) as { enabled?: boolean };
  notifyEkranRefresh("ekran1-izin-panosu");
  return data.enabled !== false;
}

/** EKRAN5 beden tablosu slaytı açık mı (varsayılan: evet) */
export async function getEkran5BedenTablosuEnabled(): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase()}/ekran5/beden-tablosu`, { cache: "no-store" });
    if (!res.ok) return true;
    const data = (await res.json()) as { enabled?: boolean };
    return data.enabled !== false;
  } catch {
    return true;
  }
}

export async function setEkran5BedenTablosuEnabled(enabled: boolean): Promise<boolean> {
  const res = await apiFetch(`${apiBase()}/ekran5/beden-tablosu`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { message?: string }).message || "Beden tablosu ayarı kaydedilemedi");
  }
  const data = (await res.json()) as { enabled?: boolean };
  notifyEkranRefresh("ekran5-beden-tablosu");
  return data.enabled !== false;
}

export type ScreenPresenceId =
  | "ekran1"
  | "ekran1b"
  | "ekran2"
  | "ekran3"
  | "ekran4"
  | "ekran5";

export type ScreenPresenceInstanceRow = {
  instanceId: string;
  openedAt: string;
  lastSeenAt: string;
  userAgent: string;
  online: boolean;
};

export type ScreenPresenceScreenRow = {
  id: ScreenPresenceId | string;
  label: string;
  path: string;
  online: boolean;
  lastSeenAt: string | null;
  openedAt: string | null;
  instances: ScreenPresenceInstanceRow[];
};

export type ScreenPresenceStatusPayload = {
  offlineAfterSec: number;
  checkedAt: string;
  screens: ScreenPresenceScreenRow[];
};

export async function postScreenHeartbeat(
  screenId: ScreenPresenceId,
  instanceId: string,
  opts?: { offline?: boolean; keepalive?: boolean }
): Promise<void> {
  const res = await fetch(`${apiBase()}/screens/heartbeat`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      screenId,
      instanceId,
      offline: opts?.offline === true,
    }),
    keepalive: opts?.keepalive === true,
  });
  if (!res.ok && !opts?.keepalive) {
    throw new Error("Ekran sinyali gönderilemedi");
  }
}

export async function getScreenPresenceStatus(
  offlineAfterSec = 180
): Promise<ScreenPresenceStatusPayload> {
  const q = new URLSearchParams({ offlineAfterSec: String(offlineAfterSec) });
  const res = await apiFetch(`${apiBase()}/screens/status?${q.toString()}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(data.message?.trim() || "Ekran durumu alınamadı");
  }
  return res.json() as Promise<ScreenPresenceStatusPayload>;
}

export async function getEkran5Target(modelId: number): Promise<{ ekran5Target: number | null; targetQuantity: number | null }> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/ekran5-target`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) return { ekran5Target: null, targetQuantity: null };
  return res.json() as Promise<{ ekran5Target: number | null; targetQuantity: number | null }>;
}

/** Ekran5 paylaşımlı manuel hedef — kaydetme (value=null → temizle) */
export async function setEkran5Target(modelId: number, value: number | null): Promise<void> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/ekran5-target`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });
  if (!res.ok) throw new Error("Hedef kaydedilemedi");
  notifyEkranRefresh("ekran5-target");
}

export type BedenCekiTargets = Record<string, number>;

export async function getBedenCekiTargets(modelId: number): Promise<{ targets: BedenCekiTargets }> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/beden-ceki-targets`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) return { targets: {} };
  return res.json() as Promise<{ targets: BedenCekiTargets }>;
}

export async function setBedenCekiTargets(modelId: number, targets: BedenCekiTargets): Promise<void> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/beden-ceki-targets`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ targets }),
  });
  if (!res.ok) throw new Error("Beden çeki hedefleri kaydedilemedi");
  notifyEkranRefresh("beden-ceki-targets");
}

/** Model oturumundaki tüm 2XL beden kayıtlarını sil — Ekran5 yenilenir */
export async function clearUtuPaket2xlBeden(modelId: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/clear-2xl-beden`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("2XL beden verileri silinemedi");
  notifyEkranRefresh("2xl-beden-cleared");
}

/** Ekran1 paylaşımlı manuel hedef — okuma */
export async function getEkran1Target(
  modelId: number
): Promise<{ ekran1Target: number | null; targetQuantity: number | null }> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/ekran1-target`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) return { ekran1Target: null, targetQuantity: null };
  return res.json() as Promise<{ ekran1Target: number | null; targetQuantity: number | null }>;
}

/** Ekran1 paylaşımlı manuel hedef — kaydetme (value=null → temizle) */
export async function setEkran1Target(modelId: number, value: number | null): Promise<void> {
  const res = await apiFetch(`${apiBase()}/product-models/${modelId}/ekran1-target`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });
  if (!res.ok) throw new Error("Hedef kaydedilemedi");
}

export async function applyUtuPaketSession(payload: {
  modelId: number;
  startDate: string;
  endDate: string;
  productName?: string;
  productModel?: string;
}): Promise<{ ok: boolean; datesUpdated: number; datesCleared?: number; datesSkipped?: number; sessionStartDate?: string }> {
  const res = await apiFetch(`${apiBase()}/utu-paket/apply-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Ütü–paket oturumu uygulanamadı");
  }
  return res.json();
}

export async function applyHedefSession(payload: {
  modelId: number;
  startDate: string;
  endDate: string;
  productName?: string;
  productModel?: string;
}): Promise<{ ok: boolean; datesUpdated: number; datesCleared?: number; datesSkipped?: number }> {
  const res = await apiFetch(`${apiBase()}/hedef/apply-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(typeof j.message === "string" ? j.message : "Oturum uygulanamadı");
  }
  return res.json();
}

export async function getTopWorkersAnalytics(params: {
  startDate: string;
  endDate: string;
  team?: Team | "";
  process?: string;
  hour?: HourFilter;
  limit?: number;
}): Promise<TopWorkerAnalytics[]> {
  const query = new URLSearchParams({
    startDate: params.startDate,
    endDate: params.endDate,
    team: params.team ?? "",
    process: params.process ?? "",
    hour: params.hour ?? "",
    limit: String(params.limit ?? 20)
  }).toString();

  const response = await apiFetch(`${apiBase()}/analytics/top-workers?${query}`, {
    cache: "no-store",
    headers: authHeaders()
  });
  if (!response.ok) throw new Error("Analiz verisi alınamadı");
  return response.json();
}

/** API toplamı: legacy t* + isteğe bağlı h* (ekran3/analiz gruplaması için) */
export type WorkerHourlyBreakdown = {
  t1000: number;
  t1300: number;
  t1600: number;
  t1830: number;
  h0900?: number;
  h1000?: number;
  h1115?: number;
  h1215?: number;
  h1300?: number;
  h1445?: number;
  h1545?: number;
  h1700?: number;
  h1830?: number;
};

export async function getWorkerHourlyBreakdown(params: {
  workerId: number;
  startDate: string;
  endDate: string;
}): Promise<WorkerHourlyBreakdown> {
  const query = new URLSearchParams({
    workerId: String(params.workerId),
    startDate: params.startDate,
    endDate: params.endDate,
  }).toString();
  const res = await apiFetch(`${apiBase()}/analytics/worker-hourly?${query}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Saatlik veri alınamadı");
  return res.json();
}

export type WorkerHourlyBreakdownRow = WorkerHourlyBreakdown & {
  workerId: number;
  name: string;
  team: string;
  process: string;
};

/** Belirli bir gün için tüm çalışanların saatlik dilim toplamları (tek istek). */
export async function getWorkerHourlyBreakdownsForDate(date: string): Promise<WorkerHourlyBreakdownRow[]> {
  const q = new URLSearchParams({ date }).toString();
  const res = await apiFetch(`${apiBase()}/analytics/workers-hourly-day?${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Günlük saatlik toplu veri alınamadı");
  return res.json();
}

export async function getDailyTrendAnalytics(params: {
  startDate: string;
  endDate: string;
  team?: Team | "";
  process?: string;
  hour?: HourFilter;
}): Promise<DailyTrendPoint[]> {
  const query = new URLSearchParams({
    startDate: params.startDate,
    endDate: params.endDate,
    team: params.team ?? "",
    process: params.process ?? "",
    hour: params.hour ?? ""
  }).toString();

  const response = await apiFetch(`${apiBase()}/analytics/daily-trend?${query}`, {
    cache: "no-store",
    headers: authHeaders()
  });
  if (!response.ok) throw new Error("Trend verisi alınamadı");
  return response.json();
}

export type GenelTamamlananDailyPoint = {
  date: string;
  genelTamamlanan: number;
  modelId: number | null;
};

export type GenelTamamlananTrend = {
  startDate: string;
  endDate: string;
  processName: string;
  stageKey: string;
  includesEkSayim: boolean;
  daily: GenelTamamlananDailyPoint[];
  summary: {
    total: number;
    avgPerDay: number;
    daysWithData: number;
    workdayCount: number;
  };
};

export async function getGenelTamamlananTrend(params: {
  startDate: string;
  endDate: string;
  processName?: string;
}): Promise<GenelTamamlananTrend> {
  const queryParams: Record<string, string> = {
    startDate: params.startDate,
    endDate: params.endDate,
  };
  const pn = params.processName?.trim();
  if (pn) queryParams.processName = pn;
  const query = new URLSearchParams(queryParams).toString();
  const response = await apiFetch(`${apiBase()}/analytics/genel-tamamlanan?${query}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!response.ok) {
    const d = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Genel tamamlanan trendi alınamadı");
  }
  return response.json() as Promise<GenelTamamlananTrend>;
}

export async function getWorkerProductionDailyDetail(params: {
  workerId: number;
  startDate: string;
  endDate: string;
  /** Aynı ada sahip tüm çalışan kayıtlarının (farklı bölüm/proses) üretimini birleştir */
  includeSameNameWorkers?: boolean;
}): Promise<WorkerProductionDayDetail[]> {
  const query = new URLSearchParams({
    workerId: String(params.workerId),
    startDate: params.startDate,
    endDate: params.endDate,
    ...(params.includeSameNameWorkers ? { includeSameNameWorkers: "1" } : {}),
  }).toString();
  const response = await apiFetch(`${apiBase()}/analytics/worker-production-detail?${query}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!response.ok) throw new Error("Kişi günlük detay alınamadı");
  return response.json();
}

export async function getWorkerDailyAnalytics(params: {
  startDate: string;
  endDate: string;
  team?: Team | "";
  process?: string;
  hour?: HourFilter;
}): Promise<WorkerDailyAnalytics[]> {
  const query = new URLSearchParams({
    startDate: params.startDate,
    endDate: params.endDate,
    team: params.team ?? "",
    process: params.process ?? "",
    hour: params.hour ?? ""
  }).toString();

  const response = await apiFetch(`${apiBase()}/analytics/worker-daily?${query}`, {
    cache: "no-store",
    headers: authHeaders()
  });
  if (!response.ok) throw new Error("İşçi günlük verisi alınamadı");
  return response.json();
}

export async function getUsers(): Promise<User[]> {
  const response = await apiFetch(`${apiBase()}/users`, { cache: "no-store", headers: authHeaders() });
  if (!response.ok) throw new Error("Kullanıcılar alınamadı");
  return response.json();
}

export async function addUser(payload: { username: string; password: string }): Promise<User> {
  const response = await apiFetch(`${apiBase()}/users`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Kullanıcı eklenemedi");
  return response.json();
}

export async function deleteUser(userId: number): Promise<void> {
  const response = await apiFetch(`${apiBase()}/users/${userId}`, {
    method: "DELETE",
    headers: { ...authHeaders() }
  });
  if (!response.ok) throw new Error("Kullanıcı silinemedi");
}

export async function resetUserPassword(userId: number, password: string): Promise<void> {
  const response = await apiFetch(`${apiBase()}/users/${userId}/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ password })
  });
  if (!response.ok) throw new Error("Şifre sıfırlanamadı");
}

export async function updateUserPermissions(userId: number, permissions: AppPermissions): Promise<AppPermissions> {
  const response = await apiFetch(`${apiBase()}/users/${userId}/permissions`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(permissions),
  });
  if (!response.ok) {
    const d = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Yetkiler güncellenemedi");
  }
  const data = (await response.json()) as { permissions: AppPermissions };
  return data.permissions;
}

export type WorkerCompStat = {
  workerId?: number;
  name: string;
  team: string;
  process: string;
  t1000: number;
  t1300: number;
  t1600: number;
  t1830: number;
  total: number;
  activeDays: number;
};

export type WorkerComparisonData = {
  worker1: WorkerCompStat | null;
  worker2: WorkerCompStat | null;
  daily: { date: string; w1: number; w2: number }[];
};

export async function getWorkerComparison(params: {
  worker1Id: number;
  worker2Id: number;
  startDate: string;
  endDate: string;
}): Promise<WorkerComparisonData> {
  const query = new URLSearchParams({
    worker1: String(params.worker1Id),
    worker2: String(params.worker2Id),
    startDate: params.startDate,
    endDate: params.endDate,
  }).toString();
  const res = await apiFetch(`${apiBase()}/analytics/worker-comparison?${query}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Karşılaştırma verisi alınamadı");
  return res.json();
}

export type TeamComparisonData = WorkerComparisonData & { teamCodes: [string, string] };

export async function getTeamComparison(params: {
  team1: string;
  team2: string;
  startDate: string;
  endDate: string;
}): Promise<TeamComparisonData> {
  const query = new URLSearchParams({
    team1: params.team1,
    team2: params.team2,
    startDate: params.startDate,
    endDate: params.endDate,
  }).toString();
  const res = await apiFetch(`${apiBase()}/analytics/team-comparison?${query}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Takim karsilastirma verisi alinamadi");
  return res.json();
}

export type PeriodTotalsBlock = {
  key: string;
  startDate: string;
  endDate: string;
  grandTotal: number;
  distinctDays: number;
  teams: { teamCode: string; total: number; activeDays: number }[];
};

export type PeriodComparisonData = { period1: PeriodTotalsBlock; period2: PeriodTotalsBlock };

export async function getPeriodComparison(params: {
  range1Start: string;
  range1End: string;
  range2Start: string;
  range2End: string;
}): Promise<PeriodComparisonData> {
  const query = new URLSearchParams(params).toString();
  const res = await apiFetch(`${apiBase()}/analytics/period-comparison?${query}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Donem karsilastirma verisi alinamadi");
  return res.json();
}


export type HedefAlertEvalPayload = {
  hedefAlertEnabled: boolean;
  alerts: { scope: string; severity: string; title: string; detail: string; pctRounded?: number }[];
  daily?: {
    genelTamamlanan: number;
    targetQty: number;
    percent: number;
    thresholdPercent: number;
    breached: boolean;
  };
  weekly?: {
    periodStart: string;
    periodEnd: string;
    fullWeekFriday: string;
    genelTamamlanan: number;
    expectedProgressQty: number;
    weeklyTargetFullWeek: number;
    weekdaysElapsedMonToToday: number;
    percentVsExpectedProgress: number;
    thresholdPercent: number;
    breached: boolean;
  };
  today: string;
  isWeekday: boolean;
  modelId: number | null;
};

export async function evaluateHedefAlertEval(dateIso?: string): Promise<HedefAlertEvalPayload> {
  const qs = dateIso && /^\d{4}-\d{2}-\d{2}$/.test(dateIso) ? `?date=${encodeURIComponent(dateIso)}` : "";
  const res = await apiFetch(`${apiBase()}/decision-support/hedef-alert-eval${qs}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Hedef uyari durumu alinamadi");
  return res.json();
}


export type ActivityLogRow = {
  id: number;
  created_at: string;
  actor_username: string;
  action: string;
  resource: string;
  details: string;
};

export type ActivityLogQuery = {
  limit?: number;
  offset?: number;
  /** Tam eşleşme (sunucu action kodu) */
  action?: string;
  /** Kullanıcı adında geçen metin */
  actor?: string;
  /** Kaynak alanında geçen metin */
  resource?: string;
  /** Ayrıntı, işlem, kaynak veya kullanıcıda arama */
  q?: string;
  /** YYYY-MM-DD */
  dateFrom?: string;
  /** YYYY-MM-DD */
  dateTo?: string;
};

export async function getActivityLogs(params?: ActivityLogQuery): Promise<ActivityLogRow[]> {
  const q = new URLSearchParams();
  if (params?.limit != null) q.set("limit", String(params.limit));
  if (params?.offset != null) q.set("offset", String(params.offset));
  if (params?.action?.trim()) q.set("action", params.action.trim());
  if (params?.actor?.trim()) q.set("actor", params.actor.trim());
  if (params?.resource?.trim()) q.set("resource", params.resource.trim());
  if (params?.q?.trim()) q.set("q", params.q.trim());
  if (params?.dateFrom?.trim()) q.set("dateFrom", params.dateFrom.trim());
  if (params?.dateTo?.trim()) q.set("dateTo", params.dateTo.trim());
  const qs = q.toString();
  const res = await apiFetch(`${apiBase()}/activity-logs${qs ? `?${qs}` : ""}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Loglar alınamadı");
  }
  return res.json();
}

// ─── Tamir Oranı ──────────────────────────────────────────────────────────────

export type RepairEntry = { processName: string; repairCount: number };

export type RepairHistoryPoint = {
  repairDate: string;
  totalRepairs: number;
  totalProduction: number;
  repairRate: number;
};

export async function getRepairs(date: string): Promise<{ date: string; entries: RepairEntry[] }> {
  const res = await apiFetch(`${apiBase()}/repairs?date=${encodeURIComponent(date)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Tamir verileri alınamadı");
  return res.json() as Promise<{ date: string; entries: RepairEntry[] }>;
}

export async function saveRepairs(payload: { date: string; entries: RepairEntry[] }): Promise<void> {
  const res = await apiFetch(`${apiBase()}/repairs`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Tamir verisi kaydedilemedi");
  }
}

export async function deleteRepairs(date: string): Promise<void> {
  const res = await apiFetch(`${apiBase()}/repairs?date=${encodeURIComponent(date)}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Tamir verisi silinemedi");
  }
}

export async function getRepairsHistory(params: {
  startDate: string;
  endDate: string;
}): Promise<RepairHistoryPoint[]> {
  const q = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate }).toString();
  const res = await apiFetch(`${apiBase()}/repairs/history?${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Tamir geçmişi alınamadı");
  return res.json() as Promise<RepairHistoryPoint[]>;
}

// ─── Ütü–Paket (ana üretimden bağımsız) ───────────────────────────────────────

export async function getUtuPaketAnalytics(params: {
  startDate: string;
  endDate: string;
  modelId?: number | null;
}): Promise<UtuPaketAnalytics> {
  const q = new URLSearchParams({
    startDate: params.startDate,
    endDate: params.endDate,
  });
  if (params.modelId != null && Number.isFinite(Number(params.modelId))) {
    q.set("modelId", String(params.modelId));
  }
  const res = await apiFetch(`${apiBase()}/utu-paket/analytics?${q.toString()}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Ütü–paket analizi alınamadı");
  }
  return res.json() as Promise<UtuPaketAnalytics>;
}

export async function getUtuPaket(date: string): Promise<UtuPaketDayPayload> {
  const res = await apiFetch(`${apiBase()}/utu-paket?date=${encodeURIComponent(date)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Ütü–paket verisi alınamadı");
  }
  return res.json() as Promise<UtuPaketDayPayload>;
}

export type Ekran1GenelIlerleme = {
  date: string;
  target: number;
  hasModelTarget: boolean;
  hasUtuPaketTarget: boolean;
  totalCompleted: number;
  todayProduced: number;
  dataStartDate: string | null;
  stages: HedefStageLineDto[];
  dailySummaryStages: HedefStageLineDto[];
  todayStages: HedefStageLineDto[];
  affectingStage: {
    sortOrder: number;
    teamLabel: string;
    processName: string;
  } | null;
};

export async function getEkran1GenelIlerleme(
  date: string,
  modelId?: number | null
): Promise<Ekran1GenelIlerleme> {
  const q = new URLSearchParams({ date });
  if (modelId != null && Number.isFinite(modelId)) q.set("modelId", String(modelId));
  const res = await apiFetch(`${apiBase()}/ekran1/genel-ilerleme?${q.toString()}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Genel ilerleme özeti alınamadı");
  }
  const raw = (await res.json()) as Record<string, unknown>;
  const stages = parseHedefStageTotalsPayload({ stages: raw.stages }).stages;
  const dailySummaryStages = parseHedefStageTotalsPayload({
    stages: raw.dailySummaryStages ?? raw.daily_summary_stages,
  }).stages;
  const todayStages = parseHedefStageTotalsPayload({
    stages: raw.todayStages ?? raw.today_stages,
  }).stages;
  return {
    date: String(raw.date ?? date),
    target: num(raw.target),
    hasModelTarget: Boolean(raw.hasModelTarget),
    hasUtuPaketTarget: Boolean(raw.hasUtuPaketTarget),
    totalCompleted: num(raw.totalCompleted),
    todayProduced: num(raw.todayProduced),
    dataStartDate: raw.dataStartDate != null ? String(raw.dataStartDate) : null,
    stages,
    dailySummaryStages,
    todayStages,
    affectingStage:
      raw.affectingStage && typeof raw.affectingStage === "object"
        ? {
            sortOrder: num((raw.affectingStage as Record<string, unknown>).sortOrder),
            teamLabel: String((raw.affectingStage as Record<string, unknown>).teamLabel ?? ""),
            processName: String((raw.affectingStage as Record<string, unknown>).processName ?? ""),
          }
        : null,
  };
}

export type TakipsanConsignmentInfo = {
  consignmentId: string;
  /** Stok / ürün referansı (68131-01-KIND-SKYBLUE403-1/Bershka) */
  productRef: string;
  productLabel: string;
  productName: string;
  modelCode: string;
  orderCode: string;
  orderQuantity: number;
  readCount: number;
};

export async function getTakipsanConsignmentInfo(consignmentId?: string): Promise<TakipsanConsignmentInfo> {
  const url = consignmentId
    ? `${apiBase()}/takipsan/consignment-info?id=${encodeURIComponent(consignmentId)}`
    : `${apiBase()}/takipsan/consignment-info`;
  const res = await apiFetch(url, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Takipsan sevkiyat bilgisi alınamadı");
  }
  return res.json() as Promise<TakipsanConsignmentInfo>;
}

export async function refreshProductModelTarget(
  id: number
): Promise<{ id: number; targetQuantity: number; productLabel?: string; orderQuantity?: number }> {
  const res = await apiFetch(`${apiBase()}/product-models/${id}/refresh-target`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Hedef adet güncellenemedi");
  }
  return res.json();
}

export async function saveUtuPaket(
  payload: Pick<UtuPaketDayPayload, "date" | "stages"> &
    Partial<
      Pick<
        UtuPaketDayPayload,
        "beden" | "packagingTarget" | "stageEkSayim" | "stageEkOnce" | "modelReferenceDate" | "paketlemeSlotBeden" | "paketlemeEkBeden"
      >
    >
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/utu-paket`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Ütü–paket verisi kaydedilemedi");
  }
  notifyEkranRefresh("utu-paket");
}

export async function deleteUtuPaket(date: string): Promise<void> {
  const res = await apiFetch(`${apiBase()}/utu-paket?date=${encodeURIComponent(date)}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Ütü–paket verisi silinemedi");
  }
}

export type UtuPaketSecondaryDayMeta = {
  secondaryModelId: number | null;
  modelInfo: { id: number; modelCode: string; productName: string } | null;
  /** Ek modelde en az bir adet girildiyse true — Ekran 5 ek slaytları açar */
  secondaryHasData?: boolean;
  /** false ise Ekran 5 yalnızca ek model slaytlarını döner */
  ekran5ShowPrimary?: boolean;
};

export async function getUtuPaketSecondaryDayMeta(date: string): Promise<UtuPaketSecondaryDayMeta> {
  const res = await apiFetch(`${apiBase()}/utu-paket-b/day-meta?date=${encodeURIComponent(date)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) return { secondaryModelId: null, modelInfo: null, secondaryHasData: false, ekran5ShowPrimary: true };
  const raw = (await res.json()) as Record<string, unknown>;
  const mid = raw.secondaryModelId;
  const secondaryModelId = mid != null && Number.isFinite(Number(mid)) ? Number(mid) : null;
  const mi = raw.modelInfo as Record<string, unknown> | null | undefined;
  const modelInfo =
    mi && mi.id != null
      ? { id: Number(mi.id), modelCode: String(mi.modelCode ?? ""), productName: String(mi.productName ?? "") }
      : null;
  const secondaryHasData = raw.secondaryHasData === true;
  const ekran5ShowPrimary = raw.ekran5ShowPrimary !== false;
  return { secondaryModelId, modelInfo, secondaryHasData, ekran5ShowPrimary };
}

export async function setUtuPaketSecondaryDayMeta(date: string, secondaryModelId: number | null): Promise<void> {
  const res = await apiFetch(`${apiBase()}/utu-paket-b/day-meta`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ date, secondaryModelId }),
  });
  if (!res.ok) throw new Error("İkinci model ayarlanamadı");
  notifyEkranRefresh("utu-paket-secondary-meta");
}

export async function setUtuPaketEkran5ShowPrimary(date: string, showPrimary: boolean): Promise<void> {
  const res = await apiFetch(`${apiBase()}/utu-paket-b/day-meta`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ date, ekran5ShowPrimary: showPrimary }),
  });
  if (!res.ok) throw new Error("Ekran 5 görünüm ayarı kaydedilemedi");
  notifyEkranRefresh("ekran5-show-primary");
}

export async function getUtuPaketSecondaryAnalytics(params: {
  startDate: string;
  endDate: string;
  modelId: number;
}): Promise<UtuPaketAnalytics> {
  const q = new URLSearchParams({
    startDate: params.startDate,
    endDate: params.endDate,
    modelId: String(params.modelId),
  });
  const res = await apiFetch(`${apiBase()}/utu-paket-b/analytics?${q.toString()}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "İkinci model ütü–paket analizi alınamadı");
  }
  return res.json() as Promise<UtuPaketAnalytics>;
}

export async function getUtuPaketSecondary(date: string, modelId: number): Promise<UtuPaketDayPayload> {
  const res = await apiFetch(
    `${apiBase()}/utu-paket-b?date=${encodeURIComponent(date)}&modelId=${modelId}`,
    { cache: "no-store", headers: authHeaders() }
  );
  if (!res.ok) throw new Error("İkinci model ütü–paket verisi alınamadı");
  const raw = (await res.json()) as UtuPaketDayPayload;
  return normalizeUtuPaketPayload({ ...raw, date });
}

export async function saveUtuPaketSecondary(payload: {
  date: string;
  modelId: number;
  stages: UtuPaketDayPayload["stages"];
  beden?: UtuPaketDayPayload["beden"];
  stageEkSayim?: UtuPaketDayPayload["stageEkSayim"];
  stageEkOnce?: UtuPaketDayPayload["stageEkOnce"];
  packagingTarget?: number;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/utu-paket-b`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("İkinci model ütü–paket kaydedilemedi");
  notifyEkranRefresh("utu-paket-secondary");
}

export async function deleteUtuPaketSecondary(date: string, modelId: number): Promise<void> {
  const res = await apiFetch(
    `${apiBase()}/utu-paket-b?date=${encodeURIComponent(date)}&modelId=${modelId}`,
    { method: "DELETE", headers: authHeaders() }
  );
  if (!res.ok) throw new Error("İkinci model ütü–paket silinemedi");
  notifyEkranRefresh("utu-paket-secondary-delete");
}

export async function getTakipsanStatus(): Promise<TakipsanStatus> {
  const res = await apiFetch(`${apiBase()}/takipsan/status`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Paketleme durumu alınamadı");
  }
  return res.json() as Promise<TakipsanStatus>;
}

export async function syncTakipsan(date?: string): Promise<{
  ok: boolean;
  packageCount?: number;
  readCount?: number;
  orderQuantity?: number;
  error?: string;
}> {
  const res = await apiFetch(`${apiBase()}/takipsan/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(date ? { date } : {}),
  });
  const d = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    packageCount?: number;
    readCount?: number;
    orderQuantity?: number;
    message?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(d.error ?? d.message ?? "Paketleme verisi güncellenemedi");
  }
  return d as { ok: boolean; packageCount?: number; readCount?: number; orderQuantity?: number };
}

export type IzinAttendanceSyncResult = {
  ok: boolean;
  date: string;
  skipped?: boolean;
  reason?: string;
  message?: string;
  attendanceDate?: string;
  attendanceTitle?: string | null;
  totalPersonnel?: number | null;
  attendanceEntryCount?: number;
  hidden: { workerId: number; name: string; description?: string }[];
  alreadyHidden: { workerId: number; name: string }[];
  unmatched: string[];
};

export type IzinAttendanceSyncStatus = {
  configured: boolean;
  syncIntervalMs: number;
  enabled: boolean;
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastDate: string | null;
  lastAttendanceTitle: string | null;
  lastHiddenCount: number | null;
  lastAlreadyHiddenCount: number | null;
  lastUnmatchedNames: string[];
};

export async function getIzinAttendanceStatus(): Promise<IzinAttendanceSyncStatus> {
  const res = await apiFetch(`${apiBase()}/izin/status`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Yoklama durumu alınamadı");
  }
  return res.json() as Promise<IzinAttendanceSyncStatus>;
}

export async function syncIzinAttendance(date?: string): Promise<IzinAttendanceSyncResult> {
  const res = await apiFetch(`${apiBase()}/izin/sync-attendance`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(date ? { date } : {}),
  });
  const d = (await res.json().catch(() => ({}))) as IzinAttendanceSyncResult & {
    message?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(d.error ?? d.message ?? "Yoklama senkronu başarısız");
  }
  return d;
}

// ─── EKRAN1 — İzin / yoklama TV panoları (izin-takip proxy) ─────────────────

export type IzinTvLeaveRow = {
  id: number;
  fullName: string;
  position: string | null;
  reason: string;
  startDate: string;
  endDate: string;
  status: "beklemede" | "onaylandi" | "reddedildi";
  createdAt?: string;
};

export type IzinTvRaporluLeave = {
  id: number;
  fullName: string;
  position: string | null;
  reason: string;
  description?: string | null;
  startDate: string;
  endDate: string;
  status: "beklemede" | "onaylandi" | "reddedildi";
};

export type IzinTvAttendanceEntry = {
  id?: number;
  cardNo?: string;
  fullName: string;
  entryDate: string;
  description: string;
  position: string | null;
};

export type IzinTvAttendanceSession = {
  id?: number;
  attendanceDate: string;
  title?: string;
  totalPersonnel?: number | null;
  uploadedAt?: string;
  entries?: IzinTvAttendanceEntry[];
  raporluLeaves?: IzinTvRaporluLeave[];
};

export async function getIzinTvLeaves(): Promise<IzinTvLeaveRow[]> {
  const res = await apiFetch(`${apiBase()}/izin/tv/leaves`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(d.error ?? d.message ?? "İzin panosu alınamadı");
  }
  const data = await res.json();
  return Array.isArray(data) ? (data as IzinTvLeaveRow[]) : [];
}

export async function getIzinTvAttendance(date?: string): Promise<IzinTvAttendanceSession | null> {
  const q = date ? `?date=${encodeURIComponent(date)}` : "";
  const res = await apiFetch(`${apiBase()}/izin/tv/attendance${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(d.error ?? d.message ?? "Yoklama panosu alınamadı");
  }
  return (await res.json()) as IzinTvAttendanceSession | null;
}

// ─── Proses Veri Satırları (sunucu kalıcı depolama) ───────────────────────────

export type ProsesVeriRow = {
  id: number;
  teamCode: string;
  teamLabel: string;
  processName: string;
  dkAdet: string;
};

export async function getProsesVeriRowsFromServer(modelCode: string): Promise<ProsesVeriRow[]> {
  const res = await apiFetch(`${apiBase()}/proses-veri/${encodeURIComponent(modelCode)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Proses veri alınamadı");
  return res.json() as Promise<ProsesVeriRow[]>;
}

export async function saveProsesVeriRowsToServer(
  modelCode: string,
  rows: Array<{ teamCode: string; teamLabel: string; processName: string; dkAdet: string }>
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/proses-veri/${encodeURIComponent(modelCode)}`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ rows }),
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(d.message ?? "Proses veri kaydedilemedi");
  }
}

// ─── İş Hesaplama (model günü verimleri) ───────────────────────────────────

export type JobCalcModelWorkerStatRow = {
  workerId: number;
  name: string;
  team: string;
  process: string;
  nominalPerHour: number;
  avgEfficiencyPercent: number | null;
  modelRosterDays: number;
  effSampleDays: number;
  avgEffectivePerHour: number | null;
};

export type JobCalcModelWorkerStatsResponse = {
  startDate: string;
  endDate: string;
  modelId: number;
  modelCode: string;
  workers: JobCalcModelWorkerStatRow[];
  overallAvgEfficiencyPercent: number | null;
  /** Hedef takip formülü: bu model günlük meta ile işaretli günlerde genel tamamlanan toplamı */
  completedGenelTotal: number;
  /** Aynı dönemde bu modele ait günlük ürün kaydı olan iş günü sayısı */
  modelMetaDayCount: number;
  /** Bu modele kayıtlı üretim günlerinin YYYY-MM-DD listesi (sıralı) */
  modelWorkDates: string[];
};

export async function getJobCalcModelWorkerStats(params: {
  modelId: number;
  modelCode: string;
  startDate: string;
  endDate: string;
}): Promise<JobCalcModelWorkerStatsResponse> {
  const q = new URLSearchParams({
    modelId: String(params.modelId),
    modelCode: params.modelCode,
    startDate: params.startDate,
    endDate: params.endDate,
  }).toString();
  const res = await apiFetch(`${apiBase()}/job-calc/model-worker-stats?${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Model verim özeti alınamadı");
  return res.json() as Promise<JobCalcModelWorkerStatsResponse>;
}

// ─── Model Analizi ───────────────────────────────────────────────────────────

export type ModelAnalysisDayLine = {
  teamCode: string;
  processName: string;
  adet: number;
};

export type ModelAnalysisDayRow = {
  date: string;
  genelTamamlanan: number;
  lines: ModelAnalysisDayLine[];
  totalProsesAdet: number;
};

export type ModelAnalysisProcessTotal = {
  teamCode: string;
  processName: string;
  adet: number;
  activeDays: number;
};

export type ModelAnalysisResponse = {
  modelId: number;
  modelCode: string;
  productName: string | null;
  startDate: string;
  endDate: string;
  workDayCount: number;
  completedGenelTotal: number;
  totalProsesAdetAllDays: number;
  days: ModelAnalysisDayRow[];
  processTotals: ModelAnalysisProcessTotal[];
};

export async function getModelAnalysisReport(params: {
  modelId: number;
  modelCode: string;
  startDate: string;
  endDate: string;
}): Promise<ModelAnalysisResponse> {
  const q = new URLSearchParams({
    modelId: String(params.modelId),
    modelCode: params.modelCode,
    startDate: params.startDate,
    endDate: params.endDate,
  }).toString();
  const res = await apiFetch(`${apiBase()}/model-analysis?${q}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error("Model analizi alınamadı");
  return res.json() as Promise<ModelAnalysisResponse>;
}

export type DatabaseHistoryEvent = {
  at: string;
  by: string;
  bytes?: number;
  tableCount?: number;
};

export type WeeklyBackupFile = {
  fileName: string;
  sundayIso: string;
  bytes: number;
  at: string;
};

export type DatabaseInfo = {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string | null;
  tableCount: number;
  lastBackupDownload: DatabaseHistoryEvent | null;
  lastRestore: DatabaseHistoryEvent | null;
  backupHistory: DatabaseHistoryEvent[];
  weeklyBackups: WeeklyBackupFile[];
};

export async function getDatabaseInfo(): Promise<DatabaseInfo> {
  const res = await apiFetch(`${apiBase()}/admin/database/info`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message || "Veritabanı bilgisi alınamadı");
  }
  return res.json() as Promise<DatabaseInfo>;
}

export async function downloadDatabaseBackup(): Promise<void> {
  const res = await apiFetch(`${apiBase()}/admin/database/backup`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message || "Yedek alınamadı");
  }
  const blob = await res.blob();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `tekstil-yedek-${stamp}.sql`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadWeeklyBackup(fileName: string): Promise<void> {
  const res = await apiFetch(`${apiBase()}/admin/database/weekly-backup/${encodeURIComponent(fileName)}`, {
    cache: "no-store",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message || "Haftalık yedek indirilemedi");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export type DensityReportSummary = {
  id: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  brand: string;
  style: string;
  article: string;
  poNumber: string;
  boxType: string;
  fileName: string;
};

export type DensityReportDetail = DensityReportSummary & {
  payload: Record<string, unknown>;
  photos: Record<string, { dataUrl: string; ext: "jpeg" | "png" } | null>;
};

export async function listDensityReports(): Promise<DensityReportSummary[]> {
  const res = await apiFetch(`${apiBase()}/density-reports`, { headers: authHeaders() });
  const data = (await res.json().catch(() => ({}))) as { message?: string } | DensityReportSummary[];
  if (!res.ok) throw new Error(typeof (data as { message?: string }).message === "string" ? (data as { message: string }).message : "Kayıtlar alınamadı");
  return Array.isArray(data) ? data : [];
}

export async function getDensityReport(id: number): Promise<DensityReportDetail> {
  const res = await apiFetch(`${apiBase()}/density-reports/${id}`, { headers: authHeaders() });
  const data = (await res.json().catch(() => ({}))) as DensityReportDetail & { message?: string };
  if (!res.ok) throw new Error(data.message || "Kayıt alınamadı");
  return data;
}

export async function saveDensityReport(body: {
  payload: unknown;
  photos?: unknown;
}): Promise<DensityReportDetail> {
  const res = await apiFetch(`${apiBase()}/density-reports`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as DensityReportDetail & { message?: string };
  if (!res.ok) throw new Error(data.message || "Kayıt kaydedilemedi");
  return data;
}

export async function updateDensityReport(
  id: number,
  body: { payload: unknown; photos?: unknown },
): Promise<DensityReportDetail> {
  const res = await apiFetch(`${apiBase()}/density-reports/${id}`, {
    method: "PUT",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as DensityReportDetail & { message?: string };
  if (!res.ok) throw new Error(data.message || "Kayıt güncellenemedi");
  return data;
}

export async function deleteDensityReport(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/density-reports/${id}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(data.message || "Kayıt silinemedi");
  }
}

export async function restoreDatabaseBackup(
  source: File | Blob | string
): Promise<{ ok: boolean; tableCount: number }> {
  const body: BodyInit = typeof source === "string" ? source : source;
  let res: Response;
  try {
    res = await apiFetch(`${adminDatabaseApiBase()}/admin/database/restore`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Content-Type": "application/sql; charset=utf-8",
      },
      body,
    });
  } catch {
    throw new Error(
      "Yedek sunucuya gönderilemedi. Backend çalışıyor mu? Dosya çok büyükse birkaç dakika sürebilir."
    );
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(err.message || err.error || "Yedek yüklenemedi");
  }
  return res.json() as Promise<{ ok: boolean; tableCount: number }>;
}
