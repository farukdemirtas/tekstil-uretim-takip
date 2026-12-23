import "./loadEnv.js";
import fs from "fs";
import express from "express";
import cors from "cors";
import { createHmac, randomUUID } from "crypto";
import { initDb } from "./db.js";
import {
  getWorkerNames,
  addWorkerName,
  updateWorkerName,
  deleteWorkerName,
  bulkInsertWorkerNames,
  syncCurrentPersonnelList,
  createWorker,
  updateWorker,
  deleteWorker,
  deleteWorkerForDate,
  deleteAllWorkersForVisibleDay,
  deleteWorkersForDate,
  hideWorkersForSingleCalendarDay,
  hideAllVisibleWorkersForSingleCalendarDay,
  copyRosterToFutureWeekdays,
  hideWorkerForSingleCalendarDay,
  unhideWorkerForSingleCalendarDay,
  listWorkersHiddenForCalendarDay,
  getDailyEntries,
  getDayProductMeta,
  upsertDayProductMeta,
  getDailyTrendAnalytics,
  getGenelTamamlananDailyTrend,
  getRangeStageTotals,
  getHedefTakipStageTotals,
  getWorkerComparisonData,
  getWorkerHourlyBreakdown,
  getWorkerHourlyBreakdownsForDate,
  getWorkerProductionDailyDetail,
  getWorkerDailyAnalytics,
  createUser,
  deleteUser,
  getUserById,
  getUsers,
  resetUserPassword,
  updateUserPermissions,
  verifyUserPassword,
  getTopWorkersAnalytics,
  getWorkers,
  getWorkersForAnalytics,
  getWorkerNameById,
  getWorkerNamesByIds,
  upsertEntriesBulk,
  upsertEntry,
  upsertWorkerNote,
  upsertEkSayim,
  upsertEkSlots,
  getProductionEntrySlots,
  getTeams,
  getProcesses,
  addTeam,
  updateTeam,
  deleteTeam,
  addProcess,
  updateProcess,
  deleteProcess,
  listTeamCodes,
  listProcessNames,
  insertActivityLog,
  listActivityLogs,
  enrichActivityLogRows,
  buildProductionSlotsLogFields,
  buildUtuPaketLogSummaryFromPayload,
  listProductModels,
  getProductModelWithBaselines,
  createProductModel,
  updateProductModel,
  deleteProductModel,
  purgeOrphanProductModelMeta,
  getEkran5Target,
  setEkran5Target,
  getBedenCekiTargets,
  setBedenCekiTargets,
  clearUtuPaket2xlBedenForModel,
  getEkran1Target,
  setEkran1Target,
  bumpEkranRefreshSignal,
  getEkranRefreshSignal,
  getEkran1IzinPanosuEnabled,
  setEkran1IzinPanosuEnabled,
  getEkran5BedenTablosuEnabled,
  setEkran5BedenTablosuEnabled,
  upsertScreenHeartbeat,
  removeScreenPresence,
  getScreenPresenceStatus,
  applyHedefSessionToDailyMeta,
  applyUtuPaketSessionToMeta,
  isProductModelTakipsanLinked,
  findModelSessionConflicts,
  getUtuPaketModelForDate,
  getRepairEntries,
  upsertRepairEntries,
  getRepairHistory,
  deleteRepairEntries,
  getUtuPaketDay,
  enrichUtuPaketDayWithModelTarget,
  getUtuPaketAnalytics,
  getUtuPaketEkran1Summary,
  getEkran1GenelIlerleme,
  refreshProductModelTargetsFromTakipsan,
  syncUtuPaketPackagingTargetForModel,
  saveUtuPaketDay,
  setUtuPaketModelReferenceDate,
  deleteUtuPaketDay,
  getUtuPaketSecondaryModelId,
  getUtuPaketSecondaryEkranMeta,
  setUtuPaketEkran5ShowPrimary,
  setUtuPaketSecondaryModelId,
  getUtuPaketSecondaryDay,
  saveUtuPaketSecondaryDay,
  deleteUtuPaketSecondaryDay,
  getUtuPaketSecondaryAnalytics,
  getProsesVeriRows,
  saveProsesVeriRows,
  getJobCalcModelWorkerStats,
  getModelAnalysisReport,
  listPersonnelBirthdays,
  listPersonnelBirthdaysToday,
  addPersonnelBirthday,
  updatePersonnelBirthday,
  deletePersonnelBirthday,
  bulkInsertPersonnelBirthdays,
  evaluateHedefAlertStatus,
  getTeamComparisonData,
  getDualRangeFactoryTotals,
  getSecondaryModelId,
  setSecondaryModelId,
  getSecondaryEntries,
  getSecondaryEntrySlots,
  upsertSecondaryEntry,
  upsertSecondaryEkSayim,
  upsertSecondaryNote,
  getSecondarySimpleTotals,
  addWorkerToSecondary,
  removeWorkerFromSecondary,
  listDensityReports,
  getDensityReport,
  createDensityReport,
  updateDensityReport,
  deleteDensityReport,
} from "./queries.js";
import { mergePermissionsPatch, normalizePermissions, permissionsJsonForDb } from "./permissions.js";
import { scheduleTakipsanSyncJob } from "./takipsanSyncJob.js";
import {
  syncTakipsanToUtuPaket,
  takipsanSyncState,
  todayTurkeyIso,
  fetchTakipsanConsignmentProductInfo,
  fetchTakipsanProductInfoForModel,
  consignmentIdsFromModel,
} from "./takipsanSync.js";
import { isTakipsanConfigured } from "./takipsanClient.js";
import { scheduleIzinAttendanceSyncJob } from "./izinAttendanceSyncJob.js";
import { scheduleWeeklyBackupJob } from "./weeklyBackupJob.js";
import { syncIzinAttendanceToRoster, izinAttendanceSyncState } from "./izinAttendanceSync.js";
import { isIzinApiConfigured, fetchLeavesBoard, fetchAttendanceBoard } from "./izinClient.js";
import {
  exportDatabaseSql,
  getDatabaseInfo,
  recordDatabaseBackupDownload,
  recordDatabaseRestore,
  restoreDatabaseFromSql,
  weeklyBackupPath,
} from "./databaseBackup.js";

const app = express();
const PORT = process.env.PORT || 4000;
const AUTH_USER = process.env.APP_USERNAME || "admin";
const AUTH_PASS = process.env.APP_PASSWORD || "admin55";
// Token secret (eski sürümde "token sabiti" gibi kullanılıyordu).
// Burada signing secret olarak kullanıyoruz.
const AUTH_TOKEN = process.env.APP_TOKEN || "yeva-local-token";
const TOKEN_SECRET = process.env.APP_TOKEN_SECRET || AUTH_TOKEN;
const ssoTickets = new Map();
const VALID_HOURS = [
  "",
  "t1000",
  "t1300",
  "t1600",
  "t1830",
  "h0900",
  "h1000",
  "h1115",
  "h1215",
  "h1300",
  "h1445",
  "h1545",
  "h1700",
  "h1830",
];

initDb();

app.use(cors());
app.use(express.json({ limit: "64mb" }));

function requireAuth(req, res, next) {
  if (req.path === "/api/health" || req.path === "/api/auth/login" || req.path === "/api/auth/sso-consume") {
    return next();
  }
  const token = req.headers["x-auth-token"];
  if (!token || typeof token !== "string") {
    return res.status(401).json({ message: "Yetkisiz istek" });
  }

  // Token format: v1.<payloadB64>.<sig>
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return res.status(401).json({ message: "Yetkisiz istek" });
  }

  const [_, payloadB64, sig] = parts;
  const expectedSig = createHmac("sha256", TOKEN_SECRET).update(payloadB64).digest("hex");
  if (expectedSig !== sig) {
    return res.status(401).json({ message: "Yetkisiz istek" });
  }

  try {
    const jsonStr = Buffer.from(payloadB64.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const payload = JSON.parse(jsonStr);
    if (!payload || typeof payload.exp !== "number" || payload.exp < Date.now()) {
      return res.status(401).json({ message: "Yetkisiz istek" });
    }
    req.user = payload;
    return next();
  } catch {
    return res.status(401).json({ message: "Yetkisiz istek" });
  }
}

function requireAdmin(req, res, next) {
  const user = req.user;
  if (!user || user.role !== "admin") {
    return res.status(403).json({ message: "Yetersiz yetki" });
  }
  return next();
}

function requirePermission(key) {
  return (req, res, next) => {
    const u = req.user;
    if (!u) return res.status(403).json({ message: "Yetersiz yetki" });
    if (u.role === "admin") return next();
    const p = u.permissions || {};
    if (p[key]) return next();
    return res.status(403).json({ message: "Yetersiz yetki" });
  };
}

function requireAnyPermission(keys) {
  return (req, res, next) => {
    const u = req.user;
    if (!u) return res.status(403).json({ message: "Yetersiz yetki" });
    if (u.role === "admin") return next();
    const p = u.permissions || {};
    if (keys.some((k) => p[k])) return next();
    return res.status(403).json({ message: "Yetersiz yetki" });
  };
}

/** TV ekranları yenileme sinyali — auth gerekmez, sadece timestamp döner */
app.get("/api/ekran-refresh-signal", async (_req, res) => {
  try {
    const result = await getEkranRefreshSignal();
    res.json(result);
  } catch {
    res.json({ signal: "0" });
  }
});

/** EKRAN1 izin panosu slaytı — auth gerekmez (TV okur) */
app.get("/api/ekran1/izin-panosu", async (_req, res) => {
  try {
    const enabled = await getEkran1IzinPanosuEnabled();
    res.json({ enabled });
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** EKRAN5 beden tablosu slaytı — auth gerekmez (TV okur) */
app.get("/api/ekran5/beden-tablosu", async (_req, res) => {
  try {
    const enabled = await getEkran5BedenTablosuEnabled();
    res.json({ enabled });
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

app.use(requireAuth);

/** EKRAN1 izin panosu slaytını aç/kapat */
app.put("/api/ekran1/izin-panosu", requirePermission("ekran1"), async (req, res) => {
  try {
    const enabled = req.body?.enabled !== false && req.body?.enabled !== 0 && req.body?.enabled !== "0";
    const result = await setEkran1IzinPanosuEnabled(enabled);
    logActivity(req, "ekran1_izin_panosu", "app_kv", { enabled: result.enabled });
    res.json(result);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

/** EKRAN5 beden tablosu slaytını aç/kapat */
app.put("/api/ekran5/beden-tablosu", requireAnyPermission(["ekran5", "utuPaket", "ayarlar"]), async (req, res) => {
  try {
    const enabled = req.body?.enabled !== false && req.body?.enabled !== 0 && req.body?.enabled !== "0";
    const result = await setEkran5BedenTablosuEnabled(enabled);
    logActivity(req, "ekran5_beden_tablosu", "app_kv", { enabled: result.enabled });
    res.json(result);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

/** TV ekranı canlılık sinyali — açık/kapalı takibi */
app.post("/api/screens/heartbeat", async (req, res) => {
  try {
    const { screenId, instanceId, offline } = req.body || {};
    if (offline) {
      await removeScreenPresence({ screenId, instanceId });
      return res.json({ ok: true, offline: true });
    }
    const result = await upsertScreenHeartbeat({
      screenId,
      instanceId,
      userAgent: req.headers["user-agent"] || "",
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ message: e instanceof Error ? e.message : "Heartbeat kaydedilemedi" });
  }
});

app.get("/api/screens/status", async (req, res) => {
  try {
    const offlineAfterSec = Number(req.query.offlineAfterSec) || 180;
    const result = await getScreenPresenceStatus({ offlineAfterSec });
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: e instanceof Error ? e.message : "Ekran durumu alınamadı" });
  }
});

function logActivity(req, action, resource, details) {
  const actor = req.user?.username || "?";
  const det =
    details === undefined || details === null
      ? ""
      : typeof details === "string"
        ? details
        : JSON.stringify(details);
  insertActivityLog({
    actor_username: actor,
    action,
    resource: resource ?? "",
    details: det,
  }).catch((e) => {
    // eslint-disable-next-line no-console
    console.error("activity_logs:", e?.message || e);
  });
}

/** İki (veya daha fazla) sevkiyat ID kaydedilince Takipsan hedeflerini topla. */
async function mergeTakipsanTargetsForProductModel(model) {
  if (!model?.id || !isTakipsanConfigured() || !isProductModelTakipsanLinked(model)) {
    return model;
  }
  const ids = consignmentIdsFromModel(model);
  if (ids.length < 2) return model;
  try {
    const info = await fetchTakipsanProductInfoForModel(model);
    await refreshProductModelTargetsFromTakipsan(info, model.id);
    await syncUtuPaketPackagingTargetForModel(model.id, info.orderQuantity, { isTakipsanLinked: true });
    const refreshed = await getProductModelWithBaselines(model.id);
    const today = todayTurkeyIso();
    const upm = await getUtuPaketModelForDate(today).catch(() => null);
    if (upm?.modelId === Number(model.id)) {
      await syncTakipsanToUtuPaket({ date: today }).catch((syncErr) => {
        console.warn("[TakipsanSync] model kaydı sonrası senkron:", String(syncErr?.message ?? syncErr));
      });
    }
    return refreshed || { ...model, targetQuantity: info.orderQuantity };
  } catch (err) {
    console.warn("[Takipsan] Sevkiyat birleştirme atlandı:", String(err?.message ?? err));
    return model;
  }
}

/** Telefon JPEG data URL (~4.5MB görsel). Küçük limit kayıtta fotoğrafları sessizce siliyordu. */
const DENSITY_PHOTO_MAX_CHARS = 6_000_000;

function sanitizeDensityPhoto(p) {
  if (!p || typeof p !== "object") return null;
  const dataUrl = typeof p.dataUrl === "string" ? p.dataUrl : "";
  const ext = p.ext === "png" ? "png" : "jpeg";
  if (!dataUrl.startsWith("data:image/") || dataUrl.length > DENSITY_PHOTO_MAX_CHARS) return null;
  return { dataUrl, ext };
}

function sanitizeDensityPhotos(raw) {
  const keys = ["cartonTop", "cartonSide", "cartonClosed", "garmentThickness", "garmentLength", "garmentWidth"];
  const cartonKeys = ["cartonTop", "cartonSide", "cartonClosed"];
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const key of keys) {
    out[key] = sanitizeDensityPhoto(src[key]);
  }
  const rows = Array.isArray(src.sizePhotos) ? src.sizePhotos : [];
  out.sizePhotos = Array.from({ length: 8 }, (_, i) => {
    const slot = rows[i] && typeof rows[i] === "object" ? rows[i] : {};
    const row = {};
    for (const key of cartonKeys) {
      row[key] = sanitizeDensityPhoto(slot[key]) || (!rows.length ? out[key] : null);
    }
    return row;
  });
  return out;
}

app.get("/api/density-reports", requirePermission("density"), async (_req, res) => {
  try {
    res.json(await listDensityReports());
  } catch (e) {
    res.status(500).json({ message: String(e?.message || e) });
  }
});

app.get("/api/density-reports/:id", requirePermission("density"), async (req, res) => {
  try {
    const row = await getDensityReport(req.params.id);
    if (!row) return res.status(404).json({ message: "Kayıt bulunamadı" });
    res.json(row);
  } catch (e) {
    res.status(500).json({ message: String(e?.message || e) });
  }
});

app.post("/api/density-reports", requirePermission("density"), async (req, res) => {
  try {
    const body = req.body || {};
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
    const row = await createDensityReport({
      createdBy: req.user?.username || "",
      brand: payload.brand || body.brand,
      style: payload.style || body.style,
      article: payload.article || body.article,
      poNumber: payload.poNumber || body.poNumber,
      boxType: payload.boxType || body.boxType,
      fileName: payload.fileName || body.fileName,
      payload,
      photos: sanitizeDensityPhotos(body.photos),
    });
    logActivity(req, "density_kaydet", "density_reports", { id: row?.id });
    res.status(201).json(row);
  } catch (e) {
    res.status(400).json({ message: String(e?.message || e) });
  }
});

app.put("/api/density-reports/:id", requirePermission("density"), async (req, res) => {
  try {
    const body = req.body || {};
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
    const row = await updateDensityReport(req.params.id, {
      brand: payload.brand || body.brand,
      style: payload.style || body.style,
      article: payload.article || body.article,
      poNumber: payload.poNumber || body.poNumber,
      boxType: payload.boxType || body.boxType,
      fileName: payload.fileName || body.fileName,
      payload,
      photos: sanitizeDensityPhotos(body.photos),
    });
    if (!row) return res.status(404).json({ message: "Kayıt bulunamadı" });
    logActivity(req, "density_guncelle", "density_reports", { id: row.id });
    res.json(row);
  } catch (e) {
    res.status(400).json({ message: String(e?.message || e) });
  }
});

app.delete("/api/density-reports/:id", requirePermission("density"), async (req, res) => {
  try {
    const ok = await deleteDensityReport(req.params.id);
    if (!ok) return res.status(404).json({ message: "Kayıt bulunamadı" });
    logActivity(req, "density_sil", "density_reports", { id: Number(req.params.id) });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ message: String(e?.message || e) });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/activity-logs", requirePermission("loglar"), async (req, res) => {
  const limit = Number(req.query.limit) || 200;
  const offset = Number(req.query.offset) || 0;
  const pick = (k) => {
    const v = req.query[k];
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  try {
    const rows = await enrichActivityLogRows(
      await listActivityLogs({
        limit,
        offset,
        action: pick("action"),
        actor: pick("actor"),
        resource: pick("resource"),
        q: pick("q"),
        dateFrom: pick("dateFrom"),
        dateTo: pick("dateTo"),
      })
    );
    res.json(rows);
  } catch (e) {
    res.status(500).json({ message: "Loglar alınamadı", error: String(e) });
  }
});

app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body;
  verifyUserPassword({ username, password })
    .then((user) => {
      if (!user) return res.status(401).json({ message: "Kullanıcı adı veya şifre hatalı" });
      const exp = Date.now() + 1000 * 60 * 60 * 24 * 30; // 30 gün
      const permissions = normalizePermissions(user.permissions, user.role);
      const payload = { id: user.id, username: user.username, role: user.role, permissions, exp };
      const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
      const sig = createHmac("sha256", TOKEN_SECRET).update(payloadB64).digest("hex");
      const token = `v1.${payloadB64}.${sig}`;
      insertActivityLog({
        actor_username: user.username,
        action: "giris",
        resource: "oturum",
        details: "",
      }).catch(() => {});
      return res.json({ token, username: user.username, role: user.role, permissions });
    })
    .catch(() => res.status(500).json({ message: "Giriş doğrulanamadı" }));
});

app.post("/api/auth/sso-ticket", (req, res) => {
  const user = req.user;
  const token = req.headers["x-auth-token"];
  if (!user || !token || typeof token !== "string") {
    return res.status(401).json({ message: "Yetkisiz" });
  }
  const ticket = randomUUID();
  ssoTickets.set(ticket, {
    token,
    username: user.username,
    role: user.role,
    permissions: user.permissions,
    exp: Date.now() + 90_000,
  });
  res.json({ ticket });
});

app.post("/api/auth/sso-consume", (req, res) => {
  const ticket = typeof req.body?.ticket === "string" ? req.body.ticket : "";
  const row = ssoTickets.get(ticket);
  if (row) ssoTickets.delete(ticket);
  if (!row || row.exp < Date.now()) {
    return res.status(401).json({ message: "SSO oturumu geçersiz veya süresi doldu" });
  }
  res.json({
    token: row.token,
    username: row.username,
    role: row.role,
    permissions: row.permissions,
  });
});

app.get("/api/users", requireAdmin, async (_req, res) => {
  try {
    const users = await getUsers();
    res.json(
      users.map((u) => ({
        id: u.id,
        username: u.username,
        role: u.role,
        created_at: u.created_at,
        permissions: normalizePermissions(u.permissions, u.role),
      }))
    );
  } catch (error) {
    res.status(500).json({ message: "Kullanıcılar alınamadı", error: String(error) });
  }
});

app.post("/api/users", requireAdmin, async (req, res) => {
  const { username, password } = req.body || {};
  try {
    const user = await createUser({ username, password });
    logActivity(req, "kullanici_olustur", "kullanici", { username: user.username, id: user.id });
    res.status(201).json(user);
  } catch (error) {
    res.status(400).json({ message: "Kullanıcı eklenemedi", error: String(error) });
  }
});

app.delete("/api/users/:id", requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  if (!userId) return res.status(400).json({ message: "Geçersiz kullanıcı id" });

  try {
    const result = await deleteUser(userId);
    if (!result.deleted) return res.status(404).json({ message: "Kullanıcı bulunamadı" });
    logActivity(req, "kullanici_sil", "kullanici", { id: userId });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Kullanıcı silinemedi", error: String(error) });
  }
});

app.post("/api/users/:id/reset-password", requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const { password } = req.body || {};
  if (!userId) return res.status(400).json({ message: "Geçersiz kullanıcı id" });

  try {
    const result = await resetUserPassword({ userId, password });
    if (!result.updated) return res.status(404).json({ message: "Kullanıcı bulunamadı" });
    logActivity(req, "sifre_sifirla", "kullanici", { id: userId });
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ message: "Şifre sıfırlanamadı", error: String(error) });
  }
});

app.patch("/api/users/:id/permissions", requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  if (!userId) return res.status(400).json({ message: "Geçersiz kullanıcı id" });

  try {
    const row = await getUserById(userId);
    if (!row) return res.status(404).json({ message: "Kullanıcı bulunamadı" });
    if (row.role !== "data_entry") {
      return res.status(400).json({ message: "Yönetici hesaplarının yetkileri değiştirilemez" });
    }
    const current = normalizePermissions(row.permissions, row.role);
    const merged = mergePermissionsPatch(current, req.body || {});
    const json = permissionsJsonForDb(merged);
    const result = await updateUserPermissions({ userId, permissionsJson: json });
    if (!result.updated) return res.status(404).json({ message: "Kullanıcı bulunamadı" });
    logActivity(req, "yetki_guncelle", "kullanici", { id: userId, permissions: merged });
    res.json({ ok: true, permissions: merged });
  } catch (error) {
    res.status(500).json({ message: "Yetkiler güncellenemedi", error: String(error) });
  }
});

app.get("/api/workers", async (_req, res) => {
  try {
    const workers = await getWorkers();
    res.json(workers);
  } catch (error) {
    res.status(500).json({ message: "Çalışanlar alınamadı", error: String(error) });
  }
});

/** Analiz + personel seçimi olan ekranlar: aktif + üretim geçmişi olan pasif kayıtlar */
app.get(
  "/api/workers/for-analysis",
  requireAnyPermission(["analysis", "ekran2", "karsilastirma", "isBitirmeHesaplama", "prosesKontrol", "araKontrol"]),
  async (_req, res) => {
    try {
      const workers = await getWorkersForAnalytics();
      res.json(workers);
    } catch (error) {
      res.status(500).json({ message: "Çalışan listesi alınamadı", error: String(error) });
    }
  },
);

/* ── İsim Havuzu (worker_names) ── */
app.get("/api/worker-names", requireAuth, async (req, res) => {
  try { res.json(await getWorkerNames()); }
  catch (e) { res.status(500).json({ message: String(e) }); }
});

app.post("/api/worker-names", requirePermission("ayarlar"), async (req, res) => {
  const { name } = req.body;
  if (!name?.trim()) return res.status(400).json({ message: "İsim boş olamaz" });
  try {
    const row = await addWorkerName(name);
    logActivity(req, "isim_havuzu_ekle", "worker_names", { id: row.id, name: row.name });
    res.status(201).json(row);
  }
  catch (e) {
    const msg = String(e);
    if (msg.includes("UNIQUE")) return res.status(409).json({ message: "Bu isim zaten kayıtlı" });
    res.status(500).json({ message: msg });
  }
});

app.put("/api/worker-names/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  const { name } = req.body;
  if (!name?.trim()) return res.status(400).json({ message: "İsim boş olamaz" });
  try {
    const r = await updateWorkerName(id, name);
    if (!r.updated) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "isim_havuzu_guncelle", "worker_names", { id, name: name.trim().toUpperCase() });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: String(e) }); }
});

app.delete("/api/worker-names/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  try {
    const r = await deleteWorkerName(id);
    if (!r.deleted) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "isim_havuzu_sil", "worker_names", { id });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: String(e) }); }
});

app.post("/api/worker-names/bulk", requirePermission("ayarlar"), async (req, res) => {
  const names = req.body?.names;
  if (!Array.isArray(names)) return res.status(400).json({ message: "names[] gerekli" });
  try {
    const r = await bulkInsertWorkerNames(names);
    logActivity(req, "isim_havuzu_toplu", "worker_names", r);
    res.json(r);
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

/**
 * Yüklenen listeyi "güncel personel listesi" kabul edip senkronize eder (bkz. syncCurrentPersonnelList).
 * dryRun=true: önizleme, hiçbir şey değişmez. dryRun=false (varsayılan): değişiklikleri uygular.
 */
app.post("/api/worker-names/sync-current-list", requirePermission("ayarlar"), async (req, res) => {
  const names = req.body?.names;
  const dryRun = !!req.body?.dryRun;
  if (!Array.isArray(names)) return res.status(400).json({ message: "names[] gerekli" });
  try {
    const r = await syncCurrentPersonnelList(names, { dryRun });
    if (!dryRun) {
      logActivity(req, "personel_listesi_senkronize", "workers", {
        eklenen: r.added.length,
        havuzdanCikan: r.removedFromPool.length,
        pasifeAlinan: r.deactivatedWorkers.length,
      });
    }
    res.json(r);
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

/* ── Doğum günleri (EKRAN1 kutlama + ayarlar) ── */
app.get("/api/personnel-birthdays", requirePermission("ayarlar"), async (_req, res) => {
  try {
    res.json(await listPersonnelBirthdays());
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.get("/api/personnel-birthdays/today", requireAnyPermission(["ekran1", "ayarlar"]), async (_req, res) => {
  try {
    res.json(await listPersonnelBirthdaysToday());
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.post("/api/personnel-birthdays", requirePermission("ayarlar"), async (req, res) => {
  const { firstName, lastName, birthDate } = req.body || {};
  try {
    const row = await addPersonnelBirthday({ firstName, lastName, birthDate });
    if (row.updated) {
      logActivity(req, "dogum_gunu_guncelle", "personnel_birthdays", { id: row.id, kaynak: "tekil_ekle" });
      return res.status(200).json(row);
    }
    logActivity(req, "dogum_gunu_ekle", "personnel_birthdays", { id: row.id });
    res.status(201).json(row);
  } catch (e) {
    const msg = String(e?.message || e);
    if (e?.code === "DUPLICATE_SAME" || /zaten kayıtlı/i.test(msg)) {
      return res.status(409).json({ message: "Bu isim ve doğum tarihi zaten kayıtlı. Aynı veri tekrar yüklenemez." });
    }
    if (msg.includes("UNIQUE")) return res.status(409).json({ message: "Bu ad ve soyad zaten kayıtlı." });
    res.status(400).json({ message: msg });
  }
});

app.put("/api/personnel-birthdays/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  const { firstName, lastName, birthDate } = req.body || {};
  try {
    const r = await updatePersonnelBirthday(id, { firstName, lastName, birthDate });
    if (!r.updated) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "dogum_gunu_guncelle", "personnel_birthdays", { id });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ message: String(e?.message || e) });
  }
});

app.delete("/api/personnel-birthdays/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  try {
    const r = await deletePersonnelBirthday(id);
    if (!r.deleted) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "dogum_gunu_sil", "personnel_birthdays", { id });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.post("/api/personnel-birthdays/bulk", requirePermission("ayarlar"), async (req, res) => {
  const rows = req.body?.rows;
  const replaceAll = req.body?.replaceAll === true;
  if (!Array.isArray(rows)) return res.status(400).json({ message: "rows[] gerekli" });
  try {
    const r = await bulkInsertPersonnelBirthdays(rows, { replaceAll });
    logActivity(req, "dogum_gunu_toplu", "personnel_birthdays", { ...r, replaceAll });
    res.json(r);
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.get("/api/teams", requireAuth, async (_req, res) => {
  try {
    res.json(await getTeams());
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.get("/api/processes", requireAuth, async (_req, res) => {
  try {
    res.json(await getProcesses());
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.post("/api/teams", requirePermission("ayarlar"), async (req, res) => {
  try {
    const row = await addTeam(req.body || {});
    logActivity(req, "bolum_ekle", "teams", { id: row.id, code: row.code, label: row.label });
    res.status(201).json(row);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.put("/api/teams/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const r = await updateTeam(id, req.body || {});
    if (!r.updated) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "bolum_guncelle", "teams", { id, ...req.body });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

app.delete("/api/teams/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const r = await deleteTeam(id);
    if (!r.deleted) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "bolum_sil", "teams", { id });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.post("/api/processes", requirePermission("ayarlar"), async (req, res) => {
  try {
    const row = await addProcess(req.body || {});
    logActivity(req, "proses_ekle", "processes", { id: row.id, name: row.name });
    res.status(201).json(row);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.put("/api/processes/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const r = await updateProcess(id, req.body || {});
    if (!r.updated) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "proses_guncelle", "processes", { id, ...req.body });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.delete("/api/processes/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const r = await deleteProcess(id);
    if (!r.deleted) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "proses_sil", "processes", { id });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.get("/api/product-models", requireAuth, async (_req, res) => {
  try {
    res.json(await listProductModels());
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.get("/api/product-models/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const row = await getProductModelWithBaselines(id);
    if (!row) return res.status(404).json({ message: "Bulunamadı" });
    res.json(row);
  } catch (e) {
    res.status(500).json({ message: String(e) });
  }
});

app.get("/api/product-models/:id/session-conflicts", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const { startDate, endDate, scope } = req.query || {};
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu" });
  }
  const sc = String(scope || "production");
  if (sc !== "production" && sc !== "utuPaket") {
    return res.status(400).json({ message: "scope production veya utuPaket olmalı" });
  }
  try {
    const conflicts = await findModelSessionConflicts({
      modelId: id,
      startDate: String(startDate),
      endDate: String(endDate),
      scope: sc,
    });
    res.json({ conflicts });
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.post("/api/product-models", requirePermission("ayarlar"), async (req, res) => {
  try {
    const teamCodes = await listTeamCodes();
    const created = await createProductModel(req.body || {}, teamCodes);
    const out = await mergeTakipsanTargetsForProductModel(created);
    logActivity(req, "urun_model_ekle", "product_models", { id: created.id, modelCode: created.modelCode });
    res.status(201).json(out);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.put("/api/product-models/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const teamCodes = await listTeamCodes();
    const updated = await updateProductModel(id, req.body || {}, teamCodes);
    const out = await mergeTakipsanTargetsForProductModel(updated);
    logActivity(req, "urun_model_guncelle", "product_models", { id, modelCode: updated.modelCode });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(out);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.delete("/api/product-models/:id", requirePermission("ayarlar"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const r = await deleteProductModel(id);
    if (!r.deleted) return res.status(404).json({ message: "Bulunamadı" });
    logActivity(req, "urun_model_sil", "product_models", { id });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Ekran5 paylaşımlı manuel hedef — okuma */
app.get("/api/product-models/:id/ekran5-target", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const result = await getEkran5Target(id);
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Ekran5 paylaşımlı manuel hedef — kaydetme / temizleme */
app.put("/api/product-models/:id/ekran5-target", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  const value = req.body?.value != null ? Number(req.body.value) : null;
  try {
    const result = await setEkran5Target(id, value);
    logActivity(req, "ekran5_hedef_guncelle", "product_models", { id, ekran5Target: result.ekran5Target });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Beden çeki hedefleri (XS–XL) — okuma */
app.get("/api/product-models/:id/beden-ceki-targets", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const result = await getBedenCekiTargets(id);
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Beden çeki hedefleri (XS–XL) — kaydetme */
app.put("/api/product-models/:id/beden-ceki-targets", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  const targets = req.body?.targets;
  try {
    const result = await setBedenCekiTargets(id, targets);
    logActivity(req, "beden_ceki_hedef_guncelle", "product_models", { id, targets: result.targets });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Model oturumundaki 2XL beden verilerini sil — Ekran5 güncellenir */
app.post("/api/product-models/:id/clear-2xl-beden", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const result = await clearUtuPaket2xlBedenForModel(id);
    logActivity(req, "2xl_beden_temizle", "product_models", { id });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Ekran1 paylaşımlı manuel hedef — okuma */
app.get("/api/product-models/:id/ekran1-target", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  try {
    const result = await getEkran1Target(id);
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

/** Ekran1 paylaşımlı manuel hedef — kaydetme / temizleme */
app.put("/api/product-models/:id/ekran1-target", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Geçersiz id" });
  const value = req.body?.value != null ? Number(req.body.value) : null;
  try {
    const result = await setEkran1Target(id, value);
    logActivity(req, "ekran1_hedef_guncelle", "product_models", { id, ekran1Target: result.ekran1Target });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(result);
  } catch (e) {
    res.status(500).json({ message: String(e.message || e) });
  }
});

app.post(
  "/api/product-models/:id/refresh-target",
  requireAnyPermission(["ayarlar", "hedefTakip"]),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ message: "Geçersiz id" });
    try {
      const existing = await getProductModelWithBaselines(id);
      if (!existing) return res.status(404).json({ message: "Bulunamadı" });
      const info = await fetchTakipsanProductInfoForModel(existing);
      await refreshProductModelTargetsFromTakipsan(info, id);
      await syncUtuPaketPackagingTargetForModel(id, info.orderQuantity, { isTakipsanLinked: true });
      const model = await getProductModelWithBaselines(id);
      if (!model) return res.status(404).json({ message: "Bulunamadı" });
      const today = todayTurkeyIso();
      const upm = await getUtuPaketModelForDate(today).catch(() => null);
      if (upm?.modelId === id && isTakipsanConfigured()) {
        await syncTakipsanToUtuPaket({ date: today }).catch((syncErr) => {
          console.warn("[TakipsanSync] refresh-target senkron:", String(syncErr?.message ?? syncErr));
        });
      }
      return res.json({
        id: model.id,
        targetQuantity: model.targetQuantity,
        productLabel: info.productRef || info.productLabel,
        productRef: info.productRef || info.productLabel,
        orderQuantity: info.orderQuantity,
        consignmentIds: info.consignmentIds || [],
      });
    } catch (e) {
      return res.status(500).json({ message: String(e.message || e) });
    }
  }
);

app.post("/api/hedef/apply-session", requireAnyPermission(["hedefTakip", "ayarlar"]), async (req, res) => {
  const { modelId, startDate, endDate, productName, productModel } = req.body || {};
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) {
    return res.status(400).json({ message: "modelId gerekli" });
  }
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu" });
  }
  try {
    const m = await getProductModelWithBaselines(mid);
    if (!m) return res.status(404).json({ message: "Model bulunamadı" });
    const pn =
      productName != null && String(productName).trim() !== ""
        ? String(productName).trim()
        : String(m.productName || "");
    const pmd =
      productModel != null && String(productModel).trim() !== ""
        ? String(productModel).trim()
        : String(m.modelCode || "");
    const result = await applyHedefSessionToDailyMeta({
      modelId: mid,
      startDate: String(startDate),
      endDate: String(endDate),
      productName: pn,
      productModel: pmd,
    });
    logActivity(req, "hedef_oturum_uygula", "hedef", JSON.stringify({ modelId: mid, startDate, endDate, dates: result.datesUpdated }));
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(result);
  } catch (e) {
    res.status(400).json({ message: String(e.message || e) });
  }
});

app.post("/api/utu-paket/apply-session", requireAnyPermission(["utuPaket", "ayarlar"]), async (req, res) => {
  const { modelId, startDate, endDate, productName, productModel } = req.body || {};
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) {
    return res.status(400).json({ message: "modelId gerekli" });
  }
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu" });
  }
  try {
    const m = await getProductModelWithBaselines(mid);
    if (!m) return res.status(404).json({ message: "Model bulunamadı" });
    const pn =
      productName != null && String(productName).trim() !== ""
        ? String(productName).trim()
        : String(m.productName || "");
    const pmd =
      productModel != null && String(productModel).trim() !== ""
        ? String(productModel).trim()
        : String(m.modelCode || "");
    const result = await applyUtuPaketSessionToMeta({
      modelId: mid,
      startDate: String(startDate),
      endDate: String(endDate),
      productName: pn,
      productModel: pmd,
    });
    logActivity(req, "utu_paket_oturum_uygula", "utu_paket_meta", {
      modelId: mid,
      startDate,
      endDate,
      dates: result.datesUpdated,
    });
    if (isProductModelTakipsanLinked(m) && isTakipsanConfigured() && Array.isArray(result.dates)) {
      for (const d of result.dates) {
        try {
          await syncTakipsanToUtuPaket({ date: d });
        } catch (syncErr) {
          // eslint-disable-next-line no-console
          console.warn(`[TakipsanSync] apply-session ${d}:`, String(syncErr?.message ?? syncErr));
        }
      }
    }
    void bumpEkranRefreshSignal().catch(() => {});
    return res.json(result);
  } catch (e) {
    return res.status(400).json({ message: String(e.message || e) });
  }
});

app.post("/api/workers", requireAuth, async (req, res) => {
  const { name, team, process, addedDate } = req.body;
  if (!name || !team || !process) {
    return res.status(400).json({ message: "name, team ve process zorunlu" });
  }

  const codes = await listTeamCodes();
  if (!codes.includes(String(team))) {
    return res.status(400).json({ message: "Geçersiz bölüm" });
  }
  const procNorm = String(process).trim().toUpperCase();
  const pnames = await listProcessNames();
  if (!pnames.includes(procNorm)) {
    return res.status(400).json({ message: "Geçersiz proses (ayarlardan tanımlı olmalı)" });
  }

  /* addedDate gönderilmezse bugünün tarihi kullanılır */
  const created_at = addedDate || new Date().toISOString().slice(0, 10);

  try {
    const worker = await createWorker({ name, team, process: procNorm, created_at });
    logActivity(req, "calisan_ekle", "workers", {
      id: worker.id,
      name: worker.name,
      team: worker.team,
      process: worker.process,
    });
    res.status(201).json(worker);
  } catch (error) {
    res.status(500).json({ message: "Çalışan eklenemedi", error: String(error) });
  }
});

app.put("/api/workers/:id", requireAuth, async (req, res) => {
  const workerId = Number(req.params.id);
  if (!workerId) return res.status(400).json({ message: "Geçersiz worker id" });

  const { process, team } = req.body;
  if (!process && !team) return res.status(400).json({ message: "process veya team zorunlu" });

  const payload = {};

  if (process) {
    const procNorm = String(process).trim().toUpperCase();
    const pnames = await listProcessNames();
    if (!pnames.includes(procNorm)) {
      return res.status(400).json({ message: "Geçersiz proses" });
    }
    payload.process = procNorm;
  }

  if (team) {
    const teamNorm = String(team).trim().toUpperCase();
    const tcodes = await listTeamCodes();
    if (!tcodes.includes(teamNorm)) {
      return res.status(400).json({ message: "Geçersiz bölüm" });
    }
    payload.team = teamNorm;
  }

  try {
    const result = await updateWorker(workerId, payload);
    if (!result.updated) return res.status(404).json({ message: "Çalışan bulunamadı" });
    const workerName = await getWorkerNameById(workerId);
    logActivity(req, "calisan_guncelle", "workers", {
      id: workerId,
      ...payload,
      name: workerName || undefined,
    });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Çalışan güncellenemedi", error: String(error) });
  }
});

app.get("/api/workers/roster-hidden", requireAuth, async (req, res) => {
  const { date } = req.query;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "date zorunlu (YYYY-MM-DD)" });
  }
  try {
    const rows = await listWorkersHiddenForCalendarDay(String(date));
    return res.json(rows);
  } catch (error) {
    return res.status(500).json({ message: "Liste alınamadı", error: String(error) });
  }
});

/** Yalnızca seçili takvim günü listede gösterme (sahada yok); üretim satırı silinmez. */
app.post("/api/workers/:id/hide-for-day", requireAuth, async (req, res) => {
  const workerId = Number(req.params.id);
  const { date } = req.body || {};
  if (!workerId || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Geçersiz çalışan veya tarih (YYYY-MM-DD)" });
  }
  try {
    const workerName = await getWorkerNameById(workerId);
    const result = await hideWorkerForSingleCalendarDay(workerId, date);
    logActivity(req, "calisan_gun_gizle", "workers", {
      id: workerId,
      date,
      name: workerName || undefined,
    });
    return res.json({ ok: true, hidden: result.hidden });
  } catch (error) {
    return res.status(500).json({ message: "Günlük gizleme başarısız", error: String(error) });
  }
});

app.delete("/api/workers/:id/hide-for-day", requireAuth, async (req, res) => {
  const workerId = Number(req.params.id);
  const { date } = req.query;
  if (!workerId || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Geçersiz çalışan veya tarih (YYYY-MM-DD)" });
  }
  try {
    const workerName = await getWorkerNameById(workerId);
    const result = await unhideWorkerForSingleCalendarDay(workerId, date);
    logActivity(req, "calisan_gun_goster", "workers", {
      id: workerId,
      date,
      name: workerName || undefined,
    });
    return res.json({ ok: true, removed: result.removed });
  } catch (error) {
    return res.status(500).json({ message: "Gizleme kaldırılamadı", error: String(error) });
  }
});

app.post("/api/workers/bulk-remove", requireAuth, async (req, res) => {
  const date = req.body?.date;
  const scopeRaw = typeof req.body?.scope === "string" ? req.body.scope.trim() : "from_day";
  const scope = scopeRaw === "only_day" ? "only_day" : "from_day";
  const workerIds = Array.isArray(req.body?.workerIds)
    ? [...new Set(req.body.workerIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Geçersiz veya eksik date (YYYY-MM-DD)" });
  }
  if (workerIds.length === 0) {
    return res.status(400).json({ message: "En az bir personel seçin" });
  }
  if (workerIds.length > 500) {
    return res.status(400).json({ message: "En fazla 500 personel seçilebilir" });
  }
  try {
    if (scope === "only_day") {
      const result = await hideWorkersForSingleCalendarDay(workerIds, date);
      logActivity(req, "calisan_secili_liste_kaldir", "workers", {
        date,
        count: result.hidden,
        ids: workerIds,
        scope: "only_day",
      });
      return res.json({ ok: true, removed: result.hidden, scope: "only_day" });
    }
    const result = await deleteWorkersForDate(workerIds, date);
    logActivity(req, "calisan_secili_liste_kaldir", "workers", {
      date,
      count: result.removed,
      ids: workerIds,
      scope: "from_day",
    });
    return res.json({ ok: true, removed: result.removed, scope: "from_day" });
  } catch (error) {
    return res.status(500).json({ message: "Seçilen personel silinemedi", error: String(error) });
  }
});

app.delete("/api/workers/for-day", requirePermission("topluListeKaldir"), async (req, res) => {
  const { date } = req.query;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: "Geçersiz veya eksik date (YYYY-MM-DD)" });
  }
  const scopeRaw = typeof req.query.scope === "string" ? req.query.scope.trim() : "from_day";
  const scope = scopeRaw === "only_day" ? "only_day" : "from_day";
  try {
    if (scope === "only_day") {
      const result = await hideAllVisibleWorkersForSingleCalendarDay(date);
      logActivity(req, "calisan_toplu_liste_kaldir", "workers", {
        date,
        count: result.hidden,
        scope: "only_day",
      });
      return res.json({ ok: true, removed: result.hidden, scope: "only_day" });
    }
    const result = await deleteAllWorkersForVisibleDay(date);
    logActivity(req, "calisan_toplu_liste_kaldir", "workers", {
      date,
      count: result.removed,
      scope: "from_day",
    });
    return res.json({ ok: true, removed: result.removed, scope: "from_day" });
  } catch (error) {
    res.status(500).json({ message: "Toplu silme başarısız", error: String(error) });
  }
});

app.post("/api/workers/copy-roster-to-dates", requireAdmin, async (req, res) => {
  const { sourceDate, endDate } = req.body || {};
  if (typeof sourceDate !== "string" || typeof endDate !== "string") {
    return res.status(400).json({ message: "sourceDate ve endDate zorunlu (YYYY-MM-DD)" });
  }
  try {
    const result = await copyRosterToFutureWeekdays(String(sourceDate), String(endDate));
    logActivity(req, "personel_roster_aktar", "workers", {
      sourceDate,
      endDate,
      ...result,
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ message: String(error.message || error) });
  }
});

app.delete("/api/workers/:id", requireAuth, async (req, res) => {
  const workerId = Number(req.params.id);
  if (!workerId) {
    return res.status(400).json({ message: "Geçersiz worker id" });
  }

  const { date } = req.query;
  // Tarih filtresi için uygun format kontrolü (YYYY-MM-DD).
  const deletedAt =
    typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;

  try {
    const workerName = await getWorkerNameById(workerId);
    const result = deletedAt ? await deleteWorkerForDate(workerId, deletedAt) : await deleteWorker(workerId);
    if (!result.deleted) {
      return res.status(404).json({ message: "Çalışan bulunamadı" });
    }
    logActivity(req, "calisan_sil", "workers", {
      id: workerId,
      date: deletedAt || "tam",
      name: workerName || undefined,
    });
    return res.json({ ok: true });
  } catch (error) {
    return res.status(500).json({ message: "Çalışan silinemedi", error: String(error) });
  }
});

app.get("/api/production/range-totals", requireAuth, async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu (YYYY-MM-DD)" });
  }
  try {
    const totals = await getRangeStageTotals(String(startDate), String(endDate));
    res.json(totals);
  } catch (error) {
    res.status(500).json({ message: "Tarih aralığı verisi alınamadı", error: String(error) });
  }
});

app.get("/api/production/hedef-stage-totals", requireAuth, async (req, res) => {
  const { startDate, endDate, modelId: modelIdRaw } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu (YYYY-MM-DD)" });
  }
  const modelId =
    modelIdRaw != null && String(modelIdRaw).trim() !== "" && Number.isFinite(Number(modelIdRaw))
      ? Number(modelIdRaw)
      : null;
  try {
    const totals = await getHedefTakipStageTotals(String(startDate), String(endDate), modelId);
    res.json(totals);
  } catch (error) {
    res.status(500).json({ message: "Hedef takip verisi alınamadı", error: String(error) });
  }
});

app.get("/api/ekran1/genel-ilerleme", requireAnyPermission(["ekran1", "hedefTakip"]), async (req, res) => {
  const { date, modelId: modelIdRaw } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu (YYYY-MM-DD)" });
  const modelId =
    modelIdRaw != null && String(modelIdRaw).trim() !== "" && Number.isFinite(Number(modelIdRaw))
      ? Number(modelIdRaw)
      : null;
  try {
    const data = await getEkran1GenelIlerleme(String(date), modelId);
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: "Genel ilerleme özeti alınamadı", error: String(err) });
  }
});

app.get("/api/analytics/worker-comparison", requirePermission("karsilastirma"), async (req, res) => {
  const { worker1, worker2, startDate, endDate } = req.query;
  if (!worker1 || !worker2 || !startDate || !endDate) {
    return res.status(400).json({ message: "worker1, worker2, startDate ve endDate zorunlu" });
  }
  if (worker1 === worker2) {
    return res.status(400).json({ message: "Aynı kişi iki kez seçilemez" });
  }
  try {
    const data = await getWorkerComparisonData({
      worker1Id: Number(worker1),
      worker2Id: Number(worker2),
      startDate: String(startDate),
      endDate: String(endDate),
    });
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: "Karşılaştırma verisi alınamadı", error: String(error) });
  }
});

app.get("/api/analytics/worker-hourly", requireAnyPermission(["analysis", "ekran2", "ekran3", "ekran4"]), async (req, res) => {
  const { workerId, startDate, endDate } = req.query;
  if (!workerId || !startDate || !endDate) {
    return res.status(400).json({ message: "workerId, startDate ve endDate zorunlu" });
  }
  try {
    const data = await getWorkerHourlyBreakdown({
      workerId: Number(workerId),
      startDate: String(startDate),
      endDate: String(endDate),
    });
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: "Saatlik veri alınamadı", error: String(error) });
  }
});

app.get(
  "/api/analytics/workers-hourly-day",
  requireAnyPermission(["analysis", "ekran2", "ekran3", "ekran4"]),
  async (req, res) => {
    const { date } = req.query;
    if (!date) {
      return res.status(400).json({ message: "date zorunlu (YYYY-MM-DD)" });
    }
    try {
      const rows = await getWorkerHourlyBreakdownsForDate(String(date));
      res.json(rows);
    } catch (error) {
      res.status(500).json({ message: "Günlük saatlik toplu veri alınamadı", error: String(error) });
    }
  }
);

app.get("/api/analytics/worker-production-detail", requireAnyPermission(["analysis", "ekran2"]), async (req, res) => {
  const { workerId, startDate, endDate, includeSameNameWorkers } = req.query;
  if (!workerId || !startDate || !endDate) {
    return res.status(400).json({ message: "workerId, startDate ve endDate zorunlu" });
  }
  const wid = Number(workerId);
  if (!Number.isFinite(wid) || wid < 1) {
    return res.status(400).json({ message: "Geçersiz workerId" });
  }
  const includeSame =
    includeSameNameWorkers === "1" ||
    includeSameNameWorkers === "true" ||
    String(includeSameNameWorkers).toLowerCase() === "yes";
  try {
    const rows = await getWorkerProductionDailyDetail({
      workerId: wid,
      startDate: String(startDate),
      endDate: String(endDate),
      includeSameNameWorkers: includeSame,
    });
    res.json(rows);
  } catch (error) {
    res.status(500).json({ message: "Kişi günlük detay alınamadı", error: String(error) });
  }
});

app.get("/api/production/day-meta", async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu (YYYY-MM-DD)" });
  try {
    const meta = await getDayProductMeta(String(date));
    res.json(meta);
  } catch (error) {
    res.status(500).json({ message: "Gün ürün bilgisi alınamadı", error: String(error) });
  }
});

app.put("/api/production/ek-slots", async (req, res) => {
  const { workerId, date, slots, hours } = req.body || {};
  if (!workerId || !date) {
    return res.status(400).json({ message: "workerId ve date zorunlu" });
  }
  try {
    await upsertEkSlots({
      workerId: Number(workerId),
      date: String(date),
      slots: slots || {},
      hours: hours || null,
    });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Ek giriş saatleri kaydedilemedi", error: String(error) });
  }
});

app.put("/api/production/ek-sayim", async (req, res) => {
  const { workerId, date, ekSayim } = req.body || {};
  if (!workerId || !date) {
    return res.status(400).json({ message: "workerId ve date zorunlu" });
  }
  try {
    const z = Math.max(0, Math.floor(Number(ekSayim) || 0));
    await upsertEkSayim({ workerId: Number(workerId), date: String(date), ekSayim: z });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Ek sayım kaydedilemedi", error: String(error) });
  }
});

app.put("/api/production/note", async (req, res) => {
  const { workerId, date, note } = req.body || {};
  if (!workerId || !date) {
    return res.status(400).json({ message: "workerId ve date zorunlu" });
  }
  try {
    await upsertWorkerNote({ workerId: Number(workerId), date: String(date), note: note ?? "" });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Not kaydedilemedi", error: String(error) });
  }
});

app.put("/api/production/day-meta", async (req, res) => {
  const { date, productName, productModel, modelId, metaSource } = req.body || {};
  if (!date) return res.status(400).json({ message: "date zorunlu (YYYY-MM-DD)" });
  try {
    const meta = await upsertDayProductMeta({
      date: String(date),
      productName: productName ?? "",
      productModel: productModel ?? "",
      modelId,
      metaSource: metaSource ?? "manual",
    });
    logActivity(req, "urun_meta_guncelle", "daily_product_meta", {
      date,
      productName: meta.productName,
      productModel: meta.productModel,
      modelId: meta.modelId,
      metaSource: meta.metaSource,
    });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json(meta);
  } catch (error) {
    res.status(500).json({ message: "Ürün bilgisi kaydedilemedi", error: String(error) });
  }
});

app.get("/api/production", async (req, res) => {
  const { date } = req.query;
  if (!date) {
    return res.status(400).json({ message: "date zorunlu (YYYY-MM-DD)" });
  }

  try {
    const rows = await getDailyEntries(String(date));
    res.json(rows);
  } catch (error) {
    res.status(500).json({ message: "Üretim verisi alınamadı", error: String(error) });
  }
});

// ─── İKİNCİ MODEL ROUTE'LARI ────────────────────────────────────────────────

/** Günün ikinci model ID'sini getir */
app.get("/api/production-b/day-meta", async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const secondaryModelId = await getSecondaryModelId(String(date));
    // Model detayını da getir
    let modelInfo = null;
    if (secondaryModelId) {
      const m = await getProductModelWithBaselines(secondaryModelId).catch(() => null);
      if (m) modelInfo = { id: m.id, modelCode: m.modelCode, productName: m.productName };
    }
    res.json({ secondaryModelId, modelInfo });
  } catch (error) {
    res.status(500).json({ message: "İkinci model bilgisi alınamadı", error: String(error) });
  }
});

/** Günün ikinci modelini ayarla (null = kaldır) */
app.put("/api/production-b/day-meta", requireAuth, async (req, res) => {
  const { date, secondaryModelId } = req.body || {};
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    await setSecondaryModelId(String(date), secondaryModelId ?? null);
    logActivity(req, "ikinci_model_ayarla", "daily_product_meta", { date, secondaryModelId: secondaryModelId ?? null });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "İkinci model ayarlanamadı", error: String(error) });
  }
});

/** İkinci model personel girişleri */
app.get("/api/production-b", async (req, res) => {
  const { date, modelId } = req.query;
  if (!date || !modelId) return res.status(400).json({ message: "date ve modelId zorunlu" });
  try {
    const rows = await getSecondaryEntries(String(date), Number(modelId));
    res.json(rows);
  } catch (error) {
    res.status(500).json({ message: "İkinci model verisi alınamadı", error: String(error) });
  }
});

/** İkinci model saat dilimi kaydet */
app.post("/api/production-b", async (req, res) => {
  const b = req.body || {};
  const { workerId, date, modelId,
    h0900 = 0, h1000 = 0, h1115 = 0, h1215 = 0,
    h1300 = 0, h1445 = 0, h1545 = 0, h1700 = 0, h1830 = 0,
  } = b;
  if (!workerId || !date || !modelId) {
    return res.status(400).json({ message: "workerId, date ve modelId zorunlu" });
  }
  try {
    const wid = Number(workerId);
    const mid = Number(modelId);
    const dateStr = String(date);
    const z = (n) => Number(n) || 0;
    const prev = await getSecondaryEntrySlots(wid, dateStr, mid);
    const unchanged = prev !== null &&
      prev.h0900 === z(h0900) && prev.h1000 === z(h1000) && prev.h1115 === z(h1115) &&
      prev.h1215 === z(h1215) && prev.h1300 === z(h1300) && prev.h1445 === z(h1445) &&
      prev.h1545 === z(h1545) && prev.h1700 === z(h1700) && prev.h1830 === z(h1830);
    await upsertSecondaryEntry({ workerId: wid, date: dateStr, modelId: mid,
      h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830 });
    if (!unchanged) {
      const workerName = await getWorkerNameById(wid);
      logActivity(req, "ikinci_model_kayit", "production_entries_b",
        { workerId: wid, date: dateStr, modelId: mid, workerName: workerName || undefined });
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "İkinci model verisi kaydedilemedi", error: String(error) });
  }
});

/** İkinci model ek_sayim */
app.put("/api/production-b/ek-sayim", async (req, res) => {
  const { workerId, date, modelId, ekSayim } = req.body || {};
  if (!workerId || !date || !modelId) return res.status(400).json({ message: "workerId, date ve modelId zorunlu" });
  try {
    await upsertSecondaryEkSayim({ workerId: Number(workerId), date: String(date), modelId: Number(modelId), ekSayim });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Ek sayım kaydedilemedi", error: String(error) });
  }
});

/** İkinci model not */
app.put("/api/production-b/note", async (req, res) => {
  const { workerId, date, modelId, note } = req.body || {};
  if (!workerId || !date || !modelId) return res.status(400).json({ message: "workerId, date ve modelId zorunlu" });
  try {
    await upsertSecondaryNote({ workerId: Number(workerId), date: String(date), modelId: Number(modelId), note: note ?? "" });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Not kaydedilemedi", error: String(error) });
  }
});

/** İkinci model aşama toplamları */
app.get("/api/production-b/stage-totals", async (req, res) => {
  const { date, modelId } = req.query;
  if (!date || !modelId) return res.status(400).json({ message: "date ve modelId zorunlu" });
  try {
    const result = await getSecondarySimpleTotals(String(date), Number(modelId));
    res.json(result);
  } catch (error) {
    res.status(500).json({ message: "Aşama toplamları alınamadı", error: String(error) });
  }
});

/** Personeli ikinci modele ekle */
app.post("/api/production-b/worker", async (req, res) => {
  const { workerId, date, modelId } = req.body || {};
  if (!workerId || !date || !modelId) return res.status(400).json({ message: "workerId, date ve modelId zorunlu" });
  try {
    await addWorkerToSecondary(Number(workerId), String(date), Number(modelId));
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Personel eklenemedi", error: String(error) });
  }
});

/** Personeli ikinci modelden kaldır */
app.delete("/api/production-b/worker", async (req, res) => {
  const { workerId, date, modelId } = req.body || {};
  if (!workerId || !date || !modelId) return res.status(400).json({ message: "workerId, date ve modelId zorunlu" });
  try {
    await removeWorkerFromSecondary(Number(workerId), String(date), Number(modelId));
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Personel kaldırılamadı", error: String(error) });
  }
});

app.get(
  "/api/analytics/top-workers",
  requireAnyPermission(["analysis", "ekran2", "ekran3", "ekran1", "ekran4"]),
  async (req, res) => {
  const { startDate, endDate, team = "", process = "", limit = "20", hour = "" } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu (YYYY-MM-DD)" });
  }

  const codes = await listTeamCodes();
  if (team && !codes.includes(String(team))) {
    return res.status(400).json({ message: "Geçersiz grup filtresi" });
  }
  const pnamesTop = await listProcessNames();
  if (process && !pnamesTop.includes(String(process))) {
    return res.status(400).json({ message: "Geçersiz proses filtresi" });
  }
  if (!VALID_HOURS.includes(String(hour))) {
    return res.status(400).json({ message: "Geçersiz saat filtresi" });
  }

  try {
    const rows = await getTopWorkersAnalytics({
      startDate: String(startDate),
      endDate: String(endDate),
      team: String(team),
      process: String(process),
      limit: Number(limit) || 20,
      hourColumn: String(hour)
    });
    return res.json(rows);
  } catch (error) {
    return res.status(500).json({ message: "Analiz verisi alınamadı", error: String(error) });
  }
});

app.get("/api/analytics/daily-trend", requireAnyPermission(["analysis", "ekran2", "ekran4"]), async (req, res) => {
  const { startDate, endDate, team = "", process = "", hour = "" } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu (YYYY-MM-DD)" });
  }
  const codes2 = await listTeamCodes();
  if (team && !codes2.includes(String(team))) {
    return res.status(400).json({ message: "Geçersiz grup filtresi" });
  }
  const pnamesTrend = await listProcessNames();
  if (process && !pnamesTrend.includes(String(process))) {
    return res.status(400).json({ message: "Geçersiz proses filtresi" });
  }
  if (!VALID_HOURS.includes(String(hour))) {
    return res.status(400).json({ message: "Geçersiz saat filtresi" });
  }

  try {
    const rows = await getDailyTrendAnalytics({
      startDate: String(startDate),
      endDate: String(endDate),
      team: String(team),
      process: String(process),
      hourColumn: String(hour)
    });
    return res.json(rows);
  } catch (error) {
    return res.status(500).json({ message: "Trend verisi alınamadı", error: String(error) });
  }
});

app.get(
  "/api/analytics/genel-tamamlanan",
  requireAnyPermission(["analysis", "ekran2", "ekran4"]),
  async (req, res) => {
    const { startDate, endDate, stageKey, processName } = req.query;
    if (!startDate || !endDate) {
      return res.status(400).json({ message: "startDate ve endDate zorunlu (YYYY-MM-DD)" });
    }
    const pn = processName != null ? String(processName).trim() : "";
    if (pn) {
      const pnames = await listProcessNames();
      if (!pnames.includes(pn)) {
        return res.status(400).json({ message: "Geçersiz proses filtresi" });
      }
    }
    try {
      const data = await getGenelTamamlananDailyTrend(String(startDate), String(endDate), {
        stageKey: stageKey != null ? String(stageKey) : "",
        processName: pn,
      });
      return res.json(data);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const status = /geçersiz|sonra olamaz/i.test(msg) ? 400 : 500;
      return res.status(status).json({ message: msg || "Genel tamamlanan verisi alınamadı" });
    }
  }
);

app.get("/api/analytics/worker-daily", requireAnyPermission(["analysis", "ekran2"]), async (req, res) => {
  const { startDate, endDate, team = "", process = "", hour = "" } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu (YYYY-MM-DD)" });
  }
  const codes3 = await listTeamCodes();
  if (team && !codes3.includes(String(team))) {
    return res.status(400).json({ message: "Geçersiz grup filtresi" });
  }
  const pnamesDaily = await listProcessNames();
  if (process && !pnamesDaily.includes(String(process))) {
    return res.status(400).json({ message: "Geçersiz proses filtresi" });
  }
  if (!VALID_HOURS.includes(String(hour))) {
    return res.status(400).json({ message: "Geçersiz saat filtresi" });
  }

  try {
    const rows = await getWorkerDailyAnalytics({
      startDate: String(startDate),
      endDate: String(endDate),
      team: String(team),
      process: String(process),
      hourColumn: String(hour)
    });
    return res.json(rows);
  } catch (error) {
    return res.status(500).json({ message: "İşçi günlük analiz verisi alınamadı", error: String(error) });
  }
});

app.post("/api/production", async (req, res) => {
  const b = req.body || {};
  const {
    workerId,
    date,
    t1000 = 0,
    t1300 = 0,
    t1600 = 0,
    t1830 = 0,
    h0900 = 0,
    h1000 = 0,
    h1115 = 0,
    h1215 = 0,
    h1300 = 0,
    h1445 = 0,
    h1545 = 0,
    h1700 = 0,
    h1830 = 0,
  } = b;
  if (!workerId || !date) {
    return res.status(400).json({ message: "workerId ve date zorunlu" });
  }

  try {
    const wid = Number(workerId);
    const dateStr = String(date);
    const z = (n) => Number(n) || 0;
    const t1000n = z(t1000);
    const t1300n = z(t1300);
    const t1600n = z(t1600);
    const t1830n = z(t1830);
    const h0900n = z(h0900);
    const h1000n = z(h1000);
    const h1115n = z(h1115);
    const h1215n = z(h1215);
    const h1300n = z(h1300);
    const h1445n = z(h1445);
    const h1545n = z(h1545);
    const h1700n = z(h1700);
    const h1830n = z(h1830);
    const prev = await getProductionEntrySlots(wid, dateStr);
    const unchanged =
      prev !== null &&
      prev.t1000 === t1000n &&
      prev.t1300 === t1300n &&
      prev.t1600 === t1600n &&
      prev.t1830 === t1830n &&
      prev.h0900 === h0900n &&
      prev.h1000 === h1000n &&
      prev.h1115 === h1115n &&
      prev.h1215 === h1215n &&
      prev.h1300 === h1300n &&
      prev.h1445 === h1445n &&
      prev.h1545 === h1545n &&
      prev.h1700 === h1700n &&
      prev.h1830 === h1830n;
    await upsertEntry({
      workerId: wid,
      date: dateStr,
      t1000: t1000n,
      t1300: t1300n,
      t1600: t1600n,
      t1830: t1830n,
      h0900: h0900n,
      h1000: h1000n,
      h1115: h1115n,
      h1215: h1215n,
      h1300: h1300n,
      h1445: h1445n,
      h1545: h1545n,
      h1700: h1700n,
      h1830: h1830n,
    });
    if (!unchanged) {
      const workerName = await getWorkerNameById(wid);
      const { slots, total } = buildProductionSlotsLogFields({
        t1000: t1000n,
        t1300: t1300n,
        t1600: t1600n,
        t1830: t1830n,
        h0900: h0900n,
        h1000: h1000n,
        h1115: h1115n,
        h1215: h1215n,
        h1300: h1300n,
        h1445: h1445n,
        h1545: h1545n,
        h1700: h1700n,
        h1830: h1830n,
      });
      logActivity(req, "uretim_kayit", "production_entries", {
        workerId: wid,
        date: dateStr,
        workerName: workerName || undefined,
        slots,
        total,
      });
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: "Üretim verisi kaydedilemedi", error: String(error) });
  }
});

app.post("/api/production/bulk", requirePermission("topluEkle"), async (req, res) => {
  const { date, entries } = req.body;
  if (!date || !Array.isArray(entries)) {
    return res.status(400).json({ message: "date ve entries (array) zorunlu" });
  }

  const z = (n) => Number(n) || 0;
  const normalized = entries.map((entry) => ({
    workerId: Number(entry.workerId),
    date: String(date),
    t1000: z(entry.t1000),
    t1300: z(entry.t1300),
    t1600: z(entry.t1600),
    t1830: z(entry.t1830),
    h0900: z(entry.h0900),
    h1000: z(entry.h1000),
    h1115: z(entry.h1115),
    h1215: z(entry.h1215),
    h1300: z(entry.h1300),
    h1445: z(entry.h1445),
    h1545: z(entry.h1545),
    h1700: z(entry.h1700),
    h1830: z(entry.h1830),
  }));

  if (normalized.some((entry) => !entry.workerId)) {
    return res.status(400).json({ message: "Geçersiz workerId bulundu" });
  }

  try {
    await upsertEntriesBulk(normalized);
    const idList = normalized.map((e) => e.workerId);
    const nameMap = await getWorkerNamesByIds(idList);
    const seen = new Set();
    const labels = [];
    for (const id of idList) {
      if (seen.has(id)) continue;
      seen.add(id);
      const nm = nameMap[id];
      labels.push(nm ? nm : `#${id}`);
    }
    let workerNames = labels.join(", ");
    if (workerNames.length > 3500) workerNames = `${workerNames.slice(0, 3490)}…`;
    logActivity(req, "uretim_toplu", "production_entries", {
      date: String(date),
      satir: normalized.length,
      workerNames,
    });
    return res.json({ ok: true, count: normalized.length });
  } catch (error) {
    return res.status(500).json({ message: "Toplu kayıt başarısız", error: String(error) });
  }
});

// ─── Tamir Oranı ─────────────────────────────────────────────────────────────

app.get("/api/repairs", requireAuth, async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const entries = await getRepairEntries(String(date));
    return res.json({ date, entries });
  } catch (err) {
    return res.status(500).json({ message: "Tamir verileri alınamadı", error: String(err) });
  }
});

app.put("/api/repairs", requireAuth, async (req, res) => {
  const { date, entries } = req.body || {};
  if (!date || !Array.isArray(entries)) {
    return res.status(400).json({ message: "date ve entries zorunlu" });
  }
  try {
    await upsertRepairEntries(String(date), entries);
    logActivity(req, "tamir_kaydet", "repair_entries", { date: String(date), count: entries.length });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ message: "Tamir verisi kaydedilemedi", error: String(err) });
  }
});

app.delete("/api/repairs", requireAuth, async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const result = await deleteRepairEntries(String(date));
    logActivity(req, "tamir_sil", "repair_entries", { date: String(date) });
    return res.json({ ok: true, deleted: result.deleted });
  } catch (err) {
    return res.status(500).json({ message: "Tamir verisi silinemedi", error: String(err) });
  }
});

app.get("/api/repairs/history", requireAuth, async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu" });
  }
  try {
    const history = await getRepairHistory(String(startDate), String(endDate));
    return res.json(history);
  } catch (err) {
    return res.status(500).json({ message: "Tamir geçmişi alınamadı", error: String(err) });
  }
});

// ─── Ütü–Paket (ana üretimden bağımsız hat) ─────────────────────────────────

app.get("/api/utu-paket/analytics", requirePermission("utuPaket"), async (req, res) => {
  const { startDate, endDate, modelId } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu" });
  }
  const mid =
    modelId != null && String(modelId).trim() !== "" && Number.isFinite(Number(modelId))
      ? Number(modelId)
      : null;
  try {
    const data = await getUtuPaketAnalytics(String(startDate), String(endDate), mid);
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: "Ütü–paket analizi alınamadı", error: String(err) });
  }
});

app.get("/api/utu-paket", requirePermission("utuPaket"), async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const data = await enrichUtuPaketDayWithModelTarget(await getUtuPaketDay(String(date)));
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: "Ütü–paket verisi alınamadı", error: String(err) });
  }
});

app.get("/api/utu-paket/ekran1-summary", requireAnyPermission(["ekran1", "utuPaket"]), async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const data = await getUtuPaketEkran1Summary(String(date));
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: "Ütü–paket özeti alınamadı", error: String(err) });
  }
});

app.put("/api/utu-paket", requirePermission("utuPaket"), async (req, res) => {
  const { date, stages, beden, packagingTarget, stageEkSayim, stageEkOnce, modelReferenceDate, paketlemeSlotBeden, paketlemeEkBeden } = req.body || {};
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    await saveUtuPaketDay(String(date), { stages, beden, packagingTarget, stageEkSayim, stageEkOnce, modelReferenceDate, paketlemeSlotBeden, paketlemeEkBeden });
    logActivity(req, "utu_paket_kaydet", "utu_paket_slots", {
      date: String(date),
      ...buildUtuPaketLogSummaryFromPayload({ stages, beden, stageEkSayim, stageEkOnce, paketlemeSlotBeden, paketlemeEkBeden }),
    });
    void bumpEkranRefreshSignal().catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ message: "Ütü–paket verisi kaydedilemedi", error: String(err) });
  }
});

app.put("/api/utu-paket/model-date", requirePermission("utuPaket"), async (req, res) => {
  const { date, modelReferenceDate } = req.body || {};
  if (!date || !modelReferenceDate) {
    return res.status(400).json({ message: "date ve modelReferenceDate zorunlu" });
  }
  try {
    const result = await setUtuPaketModelReferenceDate(String(date), String(modelReferenceDate));
    logActivity(req, "utu_paket_model_tarih", "utu_paket_meta", {
      date: String(date),
      modelReferenceDate: result.modelReferenceDate,
    });
    void bumpEkranRefreshSignal().catch(() => {});
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ message: "Model tarihi kaydedilemedi", error: String(err) });
  }
});

app.delete("/api/utu-paket", requirePermission("utuPaket"), async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const result = await deleteUtuPaketDay(String(date));
    logActivity(req, "utu_paket_sil", "utu_paket_slots", { date: String(date) });
    return res.json({ ok: true, deleted: result.deleted });
  } catch (err) {
    return res.status(500).json({ message: "Ütü–paket verisi silinemedi", error: String(err) });
  }
});

// ─── İkinci model ütü–paket ─────────────────────────────────────────────────

app.get("/api/utu-paket-b/analytics", requirePermission("utuPaket"), async (req, res) => {
  const { startDate, endDate, modelId } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ message: "startDate ve endDate zorunlu" });
  }
  if (modelId == null || !Number.isFinite(Number(modelId))) {
    return res.status(400).json({ message: "modelId zorunlu" });
  }
  try {
    const data = await getUtuPaketSecondaryAnalytics(String(startDate), String(endDate), Number(modelId));
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: "İkinci model ütü–paket analizi alınamadı", error: String(err) });
  }
});

app.get("/api/utu-paket-b/day-meta", requireAnyPermission(["utuPaket", "ekran5"]), async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    const meta = await getUtuPaketSecondaryEkranMeta(String(date));
    res.json(meta);
  } catch (err) {
    res.status(500).json({ message: "İkinci model bilgisi alınamadı", error: String(err) });
  }
});

app.put("/api/utu-paket-b/day-meta", requirePermission("utuPaket"), async (req, res) => {
  const { date, secondaryModelId, ekran5ShowPrimary } = req.body || {};
  if (!date) return res.status(400).json({ message: "date zorunlu" });
  try {
    if (secondaryModelId !== undefined) {
      await setUtuPaketSecondaryModelId(String(date), secondaryModelId ?? null);
      logActivity(req, "utu_paket_ikinci_model_ayarla", "utu_paket_meta", {
        date: String(date),
        secondaryModelId: secondaryModelId ?? null,
      });
    }
    if (ekran5ShowPrimary !== undefined) {
      await setUtuPaketEkran5ShowPrimary(String(date), Boolean(ekran5ShowPrimary));
      logActivity(req, "ekran5_birincil_goster", "utu_paket_meta", {
        date: String(date),
        ekran5ShowPrimary: Boolean(ekran5ShowPrimary),
      });
    }
    void bumpEkranRefreshSignal().catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: "İkinci model ayarlanamadı", error: String(err) });
  }
});

app.get("/api/utu-paket-b", requirePermission("utuPaket"), async (req, res) => {
  const { date, modelId } = req.query;
  if (!date || !modelId) return res.status(400).json({ message: "date ve modelId zorunlu" });
  try {
    const data = await getUtuPaketSecondaryDay(String(date), Number(modelId));
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: "İkinci model ütü–paket verisi alınamadı", error: String(err) });
  }
});

app.put("/api/utu-paket-b", requirePermission("utuPaket"), async (req, res) => {
  const { date, modelId, stages, beden, stageEkSayim, stageEkOnce, packagingTarget } = req.body || {};
  if (!date || !modelId) return res.status(400).json({ message: "date ve modelId zorunlu" });
  try {
    await saveUtuPaketSecondaryDay(String(date), Number(modelId), {
      stages,
      beden,
      stageEkSayim,
      stageEkOnce,
      packagingTarget,
    });
    logActivity(req, "utu_paket_ikinci_kaydet", "utu_paket_slots_b", {
      date: String(date),
      modelId: Number(modelId),
      ...buildUtuPaketLogSummaryFromPayload({ stages, beden, stageEkSayim, stageEkOnce }),
    });
    void bumpEkranRefreshSignal().catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: "İkinci model ütü–paket kaydedilemedi", error: String(err) });
  }
});

app.delete("/api/utu-paket-b", requirePermission("utuPaket"), async (req, res) => {
  const { date, modelId } = req.query;
  if (!date || !modelId) return res.status(400).json({ message: "date ve modelId zorunlu" });
  try {
    await deleteUtuPaketSecondaryDay(String(date), Number(modelId));
    logActivity(req, "utu_paket_ikinci_sil", "utu_paket_slots_b", { date: String(date), modelId: Number(modelId) });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: "İkinci model ütü–paket silinemedi", error: String(err) });
  }
});

// ─── Takipsan Plus → Ütü–Paket paketleme köprüsü ───────────────────────────

app.get("/api/takipsan/consignment-info", requireAnyPermission(["ayarlar", "hedefTakip", "utuPaket"]), async (req, res) => {
  try {
    // İsteğe bağlı ?id=<sevkiyatId> — belirtilmezse env'den alınır
    const overrideId = String(req.query.id || "").trim() || undefined;
    const info = await fetchTakipsanConsignmentProductInfo(overrideId);
    return res.json(info);
  } catch (err) {
    return res.status(500).json({
      message: "Takipsan sevkiyat bilgisi alınamadı",
      error: String(err?.message ?? err),
    });
  }
});

app.get("/api/takipsan/status", requirePermission("utuPaket"), async (_req, res) => {
  let lastPackages = takipsanSyncState.lastPackages || [];
  const hasCreatedAt = lastPackages.some((row) => String(row?.createdAt || row?.created_at || "").trim());
  if (!hasCreatedAt) {
    try {
      const day = await getUtuPaketDay(todayTurkeyIso());
      const stored = day?.takipsan?.packages;
      if (Array.isArray(stored) && stored.length > 0) {
        lastPackages = stored;
      }
    } catch {
      // Bellekteki durum yeterli
    }
  }
  const secondaryId = String(process.env.TAKIPSAN_SECONDARY_CONSIGNMENT_ID || "").trim();
  return res.json({
    configured: isTakipsanConfigured(),
    consignmentId: process.env.TAKIPSAN_CONSIGNMENT_ID || null,
    secondaryConsignmentId: secondaryId || null,
    syncIntervalMs: Number(process.env.TAKIPSAN_SYNC_INTERVAL_MS) || 30_000,
    ...takipsanSyncState,
    lastPackages,
  });
});

app.post("/api/takipsan/sync", requireAnyPermission(["utuPaket", "ekran5"]), async (req, res) => {
  if (!isTakipsanConfigured()) {
    return res.status(400).json({
      message:
        "Paketleme entegrasyonu yapılandırılmamış. backend/.env içinde TAKIPSAN_USERNAME, TAKIPSAN_PASSWORD, TAKIPSAN_CONSIGNMENT_ID tanımlayın.",
    });
  }
  try {
    const result = await syncTakipsanToUtuPaket({
      date: req.body?.date,
    });
    logActivity(req, "takipsan_senkron", "utu_paket_slots", {
      date: result.date,
      readCount: result.readCount,
      consignmentId: result.consignmentId,
    });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({
      message: "Paketleme verisi güncellenemedi",
      error: String(err?.message ?? err),
    });
  }
});

app.get("/api/izin/status", requireAuth, async (_req, res) => {
  return res.json({
    configured: isIzinApiConfigured(),
    syncIntervalMs: Number(process.env.IZIN_SYNC_INTERVAL_MS) || 15 * 60 * 1000,
    ...izinAttendanceSyncState,
  });
});

app.post("/api/izin/sync-attendance", requireAuth, async (req, res) => {
  if (!isIzinApiConfigured()) {
    return res.status(400).json({
      message:
        "İzin yoklama entegrasyonu yapılandırılmamış. backend/.env içinde IZIN_API_USERNAME ve IZIN_API_PASSWORD tanımlayın.",
    });
  }
  const date = String(req.body?.date ?? todayTurkeyIso()).trim();
  try {
    const result = await syncIzinAttendanceToRoster({ date });
    if (!result.skipped) {
      logActivity(req, "izin_yoklama_senkron", "worker_roster_day_hide", {
        date: result.date,
        hiddenCount: result.hidden.length,
        alreadyHiddenCount: result.alreadyHidden.length,
        unmatchedCount: result.unmatched.length,
      });
    }
    return res.json(result);
  } catch (err) {
    return res.status(500).json({
      message: "Yoklama senkronu başarısız",
      error: String(err?.message ?? err),
    });
  }
});

/** EKRAN1 TV slaytları — izin panosu verisi (sunucu → izin-takip API) */
app.get("/api/izin/tv/leaves", requireAuth, async (_req, res) => {
  if (!isIzinApiConfigured()) {
    return res.status(503).json({
      message:
        "İzin API yapılandırılmamış. backend/.env içinde IZIN_API_USERNAME ve IZIN_API_PASSWORD tanımlayın.",
    });
  }
  try {
    const data = await fetchLeavesBoard();
    return res.json(Array.isArray(data) ? data : []);
  } catch (err) {
    return res.status(502).json({
      message: "İzin panosu verisi alınamadı",
      error: String(err?.message ?? err),
    });
  }
});

/** EKRAN1 TV slaytları — yoklama panosu verisi */
app.get("/api/izin/tv/attendance", requireAuth, async (req, res) => {
  if (!isIzinApiConfigured()) {
    return res.status(503).json({
      message:
        "İzin API yapılandırılmamış. backend/.env içinde IZIN_API_USERNAME ve IZIN_API_PASSWORD tanımlayın.",
    });
  }
  const date = String(req.query?.date ?? "").trim();
  try {
    const data = await fetchAttendanceBoard(date || undefined);
    return res.json(data ?? null);
  } catch (err) {
    return res.status(502).json({
      message: "Yoklama panosu verisi alınamadı",
      error: String(err?.message ?? err),
    });
  }
});

app.get("/api/job-calc/model-worker-stats", requireAuth, async (req, res) => {
  const modelId = Number(req.query.modelId);
  const modelCode = String(req.query.modelCode ?? "").trim();
  const startDate = String(req.query.startDate ?? "").trim();
  const endDate = String(req.query.endDate ?? "").trim();
  if (!Number.isFinite(modelId) || modelId < 1) {
    return res.status(400).json({ message: "modelId zorunlu" });
  }
  if (!modelCode) {
    return res.status(400).json({ message: "modelCode zorunlu" });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return res.status(400).json({ message: "startDate ve endDate YYYY-MM-DD zorunlu" });
  }
  try {
    const data = await getJobCalcModelWorkerStats(modelId, modelCode, startDate, endDate);
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: String(err?.message || err) });
  }
});

app.get("/api/model-analysis", requireAuth, async (req, res) => {
  const modelId = Number(req.query.modelId);
  const modelCode = String(req.query.modelCode ?? "").trim();
  const startDate = String(req.query.startDate ?? "").trim();
  const endDate = String(req.query.endDate ?? "").trim();
  if (!Number.isFinite(modelId) || modelId < 1) {
    return res.status(400).json({ message: "modelId zorunlu" });
  }
  if (!modelCode) {
    return res.status(400).json({ message: "modelCode zorunlu" });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return res.status(400).json({ message: "startDate ve endDate YYYY-MM-DD zorunlu" });
  }
  try {
    const data = await getModelAnalysisReport(modelId, modelCode, startDate, endDate);
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: String(err?.message || err) });
  }
});

/* ── Proses Veri Satırları ─────────────────────────────── */
/* Okuma: giriş yapmış herkes (ana sayfada Dk/Saat/Günlük gösterimi). Yazma: veriSayfasi. */
app.get("/api/proses-veri/:modelCode", requireAuth, async (req, res) => {
  const { modelCode } = req.params;
  try {
    const rows = await getProsesVeriRows(String(modelCode));
    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ message: "Proses veri alınamadı", error: String(err) });
  }
});

app.put("/api/proses-veri/:modelCode", requirePermission("veriSayfasi"), async (req, res) => {
  const { modelCode } = req.params;
  const { rows } = req.body;
  if (!Array.isArray(rows)) return res.status(400).json({ message: "rows dizisi zorunlu" });
  try {
    await saveProsesVeriRows(String(modelCode), rows);
    return res.json({ ok: true, count: rows.length });
  } catch (err) {
    return res.status(500).json({ message: "Proses veri kaydedilemedi", error: String(err) });
  }
});


app.get("/api/decision-support/hedef-alert-eval", requireAnyPermission(["ekran1", "hedefTakip"]), async (req, res) => {
  const ref = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : "";
  try {
    const data = await evaluateHedefAlertStatus(ref || undefined);
    return res.json(data);
  } catch (e) {
    return res.status(500).json({ message: String(e?.message ?? e) });
  }
});


app.get("/api/analytics/team-comparison", requirePermission("karsilastirma"), async (req, res) => {
  const team1 = String(req.query.team1 ?? "").trim();
  const team2 = String(req.query.team2 ?? "").trim();
  const startDate = String(req.query.startDate ?? "").trim();
  const endDate = String(req.query.endDate ?? "").trim();
  if (!team1 || !team2 || !startDate || !endDate) {
    return res.status(400).json({ message: "team1, team2, startDate, endDate zorunlu" });
  }
  try {
    const data = await getTeamComparisonData({ team1, team2, startDate, endDate });
    return res.json(data);
  } catch (e) {
    return res.status(500).json({ message: String(e?.message ?? e) });
  }
});

app.get("/api/analytics/period-comparison", requirePermission("karsilastirma"), async (req, res) => {
  const r1s = String(req.query.range1Start ?? "").trim();
  const r1e = String(req.query.range1End ?? "").trim();
  const r2s = String(req.query.range2Start ?? "").trim();
  const r2e = String(req.query.range2End ?? "").trim();
  if (
    ![r1s, r1e, r2s, r2e].every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))
  ) {
    return res.status(400).json({ message: "range1Start/End ve range2Start/End YYYY-MM-DD" });
  }
  try {
    const data = await getDualRangeFactoryTotals(r1s, r1e, r2s, r2e);
    return res.json(data);
  } catch (e) {
    return res.status(500).json({ message: String(e?.message ?? e) });
  }
});

const restoreSqlBody = express.raw({
  type: ["application/sql", "text/plain", "application/octet-stream", "text/*"],
  limit: "150mb",
});

app.get("/api/admin/database/info", requireAdmin, async (_req, res) => {
  try {
    const info = await getDatabaseInfo();
    return res.json(info);
  } catch (err) {
    return res.status(500).json({ message: "Veritabanı bilgisi alınamadı", error: String(err?.message ?? err) });
  }
});

app.get("/api/admin/database/backup", requireAdmin, async (req, res) => {
  try {
    const sql = await exportDatabaseSql();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    await recordDatabaseBackupDownload({
      username: req.user?.username,
      bytes: sql.length,
    });
    logActivity(req, "veritabani_yedek", "database", { bytes: sql.length });
    res.setHeader("Content-Type", "application/sql; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="tekstil-yedek-${stamp}.sql"`);
    return res.send(sql);
  } catch (err) {
    return res.status(500).json({ message: "Yedek alınamadı", error: String(err?.message ?? err) });
  }
});

app.get("/api/admin/database/weekly-backup/:fileName", requireAdmin, async (req, res) => {
  try {
    const full = weeklyBackupPath(req.params.fileName);
    if (!full || !fs.existsSync(full)) {
      return res.status(404).json({ message: "Haftalık yedek bulunamadı" });
    }
    res.setHeader("Content-Type", "application/sql; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${req.params.fileName}"`);
    return res.sendFile(full);
  } catch (err) {
    return res.status(500).json({ message: "Haftalık yedek indirilemedi", error: String(err?.message ?? err) });
  }
});

app.post("/api/admin/database/restore", requireAdmin, restoreSqlBody, async (req, res) => {
  try {
    const sql = req.body?.length ? req.body.toString("utf8") : "";
    const result = await restoreDatabaseFromSql(sql);
    await bumpEkranRefreshSignal().catch(() => {});
    await recordDatabaseRestore({
      username: req.user?.username,
      tableCount: result.tableCount,
      bytes: sql.length,
    }).catch((e) => {
      // eslint-disable-next-line no-console
      console.error("db_last_restore kaydı:", e?.message || e);
    });
    logActivity(req, "veritabani_geri_yukle", "database", {
      tableCount: result.tableCount,
      bytes: sql.length,
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(500).json({ message: "Yedek yüklenemedi", error: String(err?.message ?? err) });
  }
});

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Backend running on http://localhost:${PORT}`);
  void purgeOrphanProductModelMeta().catch((e) => {
    console.error("[tekstil] orphan model meta cleanup:", e?.message || e);
  });
  scheduleTakipsanSyncJob();
  scheduleIzinAttendanceSyncJob();
  scheduleWeeklyBackupJob();
});
