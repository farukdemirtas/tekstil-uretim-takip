import db from "./db.js";
import { turkeyCalendarDayStartUtcSql, turkeyCalendarDayEndUtcSql, utcNowSqlite } from "./datetimeIstanbul.js";
import { pbkdf2Sync, randomBytes, timingSafeEqual } from "crypto";
import { DEFAULT_DATA_ENTRY_PERMISSIONS, permissionsJsonForDb } from "./permissions.js";
import { splitTakipsanProductLabel, buildTakipsanProductLabel } from "./takipsanProduct.js";

const DEFAULT_PERMS_JSON = permissionsJsonForDb(DEFAULT_DATA_ENTRY_PERMISSIONS);

/** Tek satır üretim toplamı: eski dört (10:00–18:30) + yeni dokuz saat dilimi */
const PRODUCTION_SUM_SQL =
  "COALESCE(p.t1000, 0) + COALESCE(p.t1300, 0) + COALESCE(p.t1600, 0) + COALESCE(p.t1830, 0) + " +
  "COALESCE(p.h0900, 0) + COALESCE(p.h1000, 0) + COALESCE(p.h1115, 0) + COALESCE(p.h1215, 0) + " +
  "COALESCE(p.h1300, 0) + COALESCE(p.h1445, 0) + COALESCE(p.h1545, 0) + COALESCE(p.h1700, 0) + COALESCE(p.h1830, 0)";

/**
 * Saatsiz ek giriş sütunu. Saat kutuları ana saate yazıldığı için burada tekrar toplanmaz.
 * Yalnızca Ekran 1 genel ilerleme ve Günlük Özet’e eklenir.
 */
const EK_GIRIS_SQL = "COALESCE(p.ek_sayim, 0)";

/** Normal üretim satırı. Ek giriş bu ifadeye girmez. */
const HEDEF_PRODUCTION_LINE_SQL = `(${PRODUCTION_SUM_SQL})`;

function progressLineSql(includeEk) {
  if (!includeEk) return HEDEF_PRODUCTION_LINE_SQL;
  return `(${PRODUCTION_SUM_SQL} + ${EK_GIRIS_SQL})`;
}

function hashPassword(password, salt) {
  return pbkdf2Sync(password, salt, 310000, 64, "sha512").toString("hex");
}

function constantTimeEqual(a, b) {
  try {
    const bufA = Buffer.from(a, "hex");
    const bufB = Buffer.from(b, "hex");
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function getWorkerNames() {
  return new Promise((resolve, reject) => {
    db.all("SELECT id, name FROM worker_names ORDER BY name COLLATE NOCASE", [], (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

export function addWorkerName(name) {
  return new Promise((resolve, reject) => {
    db.run("INSERT INTO worker_names (name) VALUES (?)", [name.trim().toUpperCase()], function (err) {
      if (err) return reject(err);
      resolve({ id: this.lastID, name: name.trim().toUpperCase() });
    });
  });
}

/**
 * İsim havuzu güncellemesi: aynı metne sahip tüm `workers` satırlarını da yeniler
 * (ana ekran listesi, veri girişi, TV/ekran özetleri `workers.name` üzerinden gider).
 */
export function updateWorkerName(id, name) {
  const newName = name.trim().toUpperCase();
  return new Promise((resolve, reject) => {
    db.get("SELECT name FROM worker_names WHERE id = ?", [id], (err, row) => {
      if (err) return reject(err);
      if (!row) return resolve({ updated: false, workersRenamed: 0 });
      const oldName = String(row.name);
      if (oldName === newName) return resolve({ updated: true, workersRenamed: 0 });

      db.run("BEGIN", (bErr) => {
        if (bErr) return reject(bErr);
        db.run("UPDATE worker_names SET name = ? WHERE id = ?", [newName, id], function (e1) {
          if (e1) {
            return db.run("ROLLBACK", () => reject(e1));
          }
          if (this.changes === 0) {
            return db.run("ROLLBACK", () => resolve({ updated: false, workersRenamed: 0 }));
          }
          db.run("UPDATE workers SET name = ? WHERE name = ?", [newName, oldName], function (e2) {
            const n = e2 ? 0 : this.changes;
            if (e2) {
              return db.run("ROLLBACK", () => reject(e2));
            }
            db.run("COMMIT", (e3) => {
              if (e3) return reject(e3);
              resolve({ updated: true, workersRenamed: n });
            });
          });
        });
      });
    });
  });
}

export function deleteWorkerName(id) {
  return new Promise((resolve, reject) => {
    db.run("DELETE FROM worker_names WHERE id = ?", [id], function (err) {
      if (err) return reject(err);
      resolve({ deleted: this.changes > 0 });
    });
  });
}

/** Toplu Excel: aynı isim tekrar yüklenmez (duplicateSame). */
export function bulkInsertWorkerNames(names) {
  const list = Array.isArray(names) ? names : [];
  return new Promise((resolve, reject) => {
    if (list.length === 0) {
      resolve({ inserted: 0, skippedInvalid: 0, duplicateSame: 0 });
      return;
    }
    let inserted = 0;
    let skippedInvalid = 0;
    let duplicateSame = 0;

    db.run("BEGIN", (bErr) => {
      if (bErr) return reject(bErr);

      const fail = (e) => {
        db.run("ROLLBACK", () => reject(e));
      };

      const step = (i) => {
        if (i >= list.length) {
          db.run("COMMIT", (cErr) => {
            if (cErr) return reject(cErr);
            resolve({ inserted, skippedInvalid, duplicateSame });
          });
          return;
        }
        const n = String(list[i] ?? "").trim().toUpperCase().replace(/\s+/g, " ");
        if (!n) {
          skippedInvalid++;
          step(i + 1);
          return;
        }
        db.get("SELECT id FROM worker_names WHERE name = ?", [n], (gErr, row) => {
          if (gErr) return fail(gErr);
          if (row) {
            duplicateSame++;
            step(i + 1);
            return;
          }
          db.run("INSERT INTO worker_names (name) VALUES (?)", [n], function (insErr) {
            if (insErr) return fail(insErr);
            inserted++;
            step(i + 1);
          });
        });
      };

      step(0);
    });
  });
}

/**
 * Excel'den yüklenen listeyi "güncel personel listesi" olarak kabul edip senkronize eder:
 *  - Yeni listede olup isim havuzunda (worker_names) olmayan isimler eklenir.
 *  - İsim havuzunda olup yeni listede olmayan isimler (ayrılmış personel) havuzdan çıkarılır
 *    (yalnızca "Çalışan Ekle" otomatik tamamlama havuzu; geçmiş üretim kayıtlarını etkilemez).
 *  - Aktif (deleted_at IS NULL) `workers` kaydı olup yeni listede adı geçmeyenler SOFT DELETE edilir
 *    (deleted_at = bugün) — böylece aktif seçim listelerinden düşerler, ama geçmiş üretim/analiz
 *    verileri asla silinmez (analiz sorguları deleted_at > production_date olan kayıtları hâlâ sayar).
 * dryRun=true iken hiçbir değişiklik yapılmaz, yalnızca ne olacağı önizlenir.
 */
export function syncCurrentPersonnelList(names, { dryRun = false } = {}) {
  const normalized = Array.from(
    new Set(
      (Array.isArray(names) ? names : [])
        .map((n) => String(n ?? "").trim().toUpperCase().replace(/\s+/g, " "))
        .filter(Boolean)
    )
  );
  const currentSet = new Set(normalized);
  const normName = (n) => String(n ?? "").trim().toUpperCase().replace(/\s+/g, " ");

  return new Promise((resolve, reject) => {
    db.all("SELECT id, name FROM worker_names", [], (err, poolRows) => {
      if (err) return reject(err);
      const poolNameSet = new Set((poolRows || []).map((r) => normName(r.name)));
      const toInsert = normalized.filter((n) => !poolNameSet.has(n));
      const toRemoveFromPool = (poolRows || []).filter((r) => !currentSet.has(normName(r.name)));

      db.all(
        "SELECT id, name, team, process FROM workers WHERE deleted_at IS NULL",
        [],
        (err2, activeWorkers) => {
          if (err2) return reject(err2);
          const toDeactivate = (activeWorkers || []).filter((w) => !currentSet.has(normName(w.name)));

          const summary = {
            currentListCount: normalized.length,
            added: toInsert,
            removedFromPool: toRemoveFromPool.map((r) => r.name),
            deactivatedWorkers: toDeactivate.map((w) => ({ id: w.id, name: w.name, team: w.team, process: w.process })),
          };

          if (dryRun) return resolve(summary);

          db.run("BEGIN", (bErr) => {
            if (bErr) return reject(bErr);
            const fail = (e) => db.run("ROLLBACK", () => reject(e));

            const insertNext = (i) => {
              if (i >= toInsert.length) return removeNext(0);
              db.run("INSERT INTO worker_names (name) VALUES (?)", [toInsert[i]], (e) => {
                if (e) return fail(e);
                insertNext(i + 1);
              });
            };
            const removeNext = (i) => {
              if (i >= toRemoveFromPool.length) return deactivateNext(0);
              db.run("DELETE FROM worker_names WHERE id = ?", [toRemoveFromPool[i].id], (e) => {
                if (e) return fail(e);
                removeNext(i + 1);
              });
            };
            const deactivateNext = (i) => {
              if (i >= toDeactivate.length) {
                return db.run("COMMIT", (cErr) => {
                  if (cErr) return reject(cErr);
                  resolve(summary);
                });
              }
              db.run(
                "UPDATE workers SET deleted_at = COALESCE(deleted_at, date('now')) WHERE id = ?",
                [toDeactivate[i].id],
                (e) => {
                  if (e) return fail(e);
                  deactivateNext(i + 1);
                }
              );
            };

            insertNext(0);
          });
        }
      );
    });
  });
}

export function getWorkers() {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT id, name, team, process, created_at
       FROM workers
       WHERE deleted_at IS NULL
       ORDER BY team, process, name`,
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
}

/** Analiz / kişi raporu: aktif personel + geçmişte üretim kaydı olan pasif (listeden düşmüş) kayıtlar */
export function getWorkersForAnalytics() {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT w.id, w.name, w.team, w.process, w.created_at, w.deleted_at
       FROM workers w
       WHERE w.deleted_at IS NULL
          OR EXISTS (SELECT 1 FROM production_entries p WHERE p.worker_id = w.id)
       ORDER BY (w.deleted_at IS NULL) DESC, w.team, w.process, w.name`,
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
}

/** Aktivite logu için (silinmiş / pasif çalışanlar dahil). */
export function getWorkerNameById(workerId) {
  return new Promise((resolve, reject) => {
    db.get("SELECT name FROM workers WHERE id = ?", [workerId], (err, row) => {
      if (err) return reject(err);
      resolve(row?.name != null ? String(row.name) : "");
    });
  });
}

export function getWorkerNamesByIds(workerIds) {
  const ids = [...new Set((workerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (ids.length === 0) return Promise.resolve({});
  const placeholders = ids.map(() => "?").join(",");
  return new Promise((resolve, reject) => {
    db.all(`SELECT id, name FROM workers WHERE id IN (${placeholders})`, ids, (err, rows) => {
      if (err) return reject(err);
      const map = {};
      for (const r of rows || []) map[Number(r.id)] = String(r.name);
      resolve(map);
    });
  });
}

export function createWorker({ name, team, process, created_at }) {
  const addedDate = created_at || new Date().toISOString().slice(0, 10);
  return new Promise((resolve, reject) => {
    db.run(
      "INSERT INTO workers (name, team, process, created_at) VALUES (?, ?, ?, ?)",
      [name, team, process, addedDate],
      function onInsert(err) {
        if (err) return reject(err);
        resolve({ id: this.lastID, name, team, process, created_at: addedDate });
      }
    );
  });
}

export function updateWorker(workerId, { process, team }) {
  const updates = [];
  const params = [];
  if (process !== undefined) { updates.push("process = ?"); params.push(process); }
  if (team !== undefined) { updates.push("team = ?"); params.push(team); }
  if (updates.length === 0) return Promise.resolve({ updated: false });
  params.push(workerId);
  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE workers SET ${updates.join(", ")} WHERE id = ?`,
      params,
      function onUpdate(err) {
        if (err) return reject(err);
        resolve({ updated: this.changes > 0 });
      }
    );
  });
}

export function deleteWorker(workerId) {
  // NOTE: Hard delete yerine soft delete kullanıyoruz.
  // Böylece geçmiş üretim kayıtları silinmeden, tarih bazlı sorgularda görünmeye devam eder.
  return new Promise((resolve, reject) => {
    db.run("UPDATE workers SET deleted_at = COALESCE(deleted_at, date('now')) WHERE id = ?", [workerId], function onUpdate(err) {
      if (err) return reject(err);
      resolve({ deleted: this.changes > 0 });
    });
  });
}

export function deleteWorkerForDate(workerId, date) {
  return new Promise((resolve, reject) => {
    /* deleted_at = ilk listeden düşüldüğü gün. Daha sonraki bir tarihle sil denirse tarihi ileri alma —
       yoksa o gün ve öncesi tekrar görünür; geçmiş günler etkilenmiş gibi olur. */
    db.run(
      `UPDATE workers SET deleted_at = CASE
         WHEN deleted_at IS NULL OR deleted_at > ? THEN ?
         ELSE deleted_at
       END
       WHERE id = ?`,
      [date, date, workerId],
      function onUpdate(err) {
        if (err) return reject(err);
        resolve({ deleted: this.changes > 0 });
      }
    );
  });
}

/** Ana ekranda seçili günde görünen tüm çalışanları listeden kaldırır (soft delete). Üretim satırları silinmez; seçilen günden önceki günler analizde ve listede kalır. */
export function deleteAllWorkersForVisibleDay(date) {
  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE workers SET deleted_at = CASE
         WHEN deleted_at IS NULL OR deleted_at > ? THEN ?
         ELSE deleted_at
       END
       WHERE (created_at IS NULL OR created_at <= ?)
         AND (deleted_at IS NULL OR deleted_at > ?)`,
      [date, date, date, date],
      function onUpdate(err) {
        if (err) return reject(err);
        resolve({ removed: this.changes });
      }
    );
  });
}

/** Tek çalışan: yalnızca o gün listede gösterme (sahada yok). */
export function hideWorkerForSingleCalendarDay(workerId, date) {
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT OR IGNORE INTO worker_roster_day_hide (worker_id, hide_date) VALUES (?, ?)`,
      [workerId, date],
      function onRun(err) {
        if (err) return reject(err);
        resolve({ hidden: this.changes > 0 });
      }
    );
  });
}

/** O gün için roster gizlemesi olan çalışanlar (geri alma listesi). */
export function listWorkersHiddenForCalendarDay(date) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT w.id AS workerId, w.name AS name
       FROM worker_roster_day_hide h
       JOIN workers w ON w.id = h.worker_id
       WHERE h.hide_date = ?
       ORDER BY w.name`,
      [date],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      }
    );
  });
}

/** Tek çalışan: o gün için gizlemeyi kaldır (yeniden listele). */
export function unhideWorkerForSingleCalendarDay(workerId, date) {
  return new Promise((resolve, reject) => {
    db.run(
      `DELETE FROM worker_roster_day_hide WHERE worker_id = ? AND hide_date = ?`,
      [workerId, date],
      function onRun(err) {
        if (err) return reject(err);
        resolve({ removed: this.changes > 0 });
      }
    );
  });
}

function normalizePositiveIntIds(workerIds) {
  if (!Array.isArray(workerIds)) return [];
  return [...new Set(workerIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
}

/** Seçilen çalışanları listeden kaldırır (soft delete, seçilen günden itibaren). */
export function deleteWorkersForDate(workerIds, date) {
  const ids = normalizePositiveIntIds(workerIds);
  if (ids.length === 0) return Promise.resolve({ removed: 0 });
  const placeholders = ids.map(() => "?").join(",");
  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE workers SET deleted_at = CASE
         WHEN deleted_at IS NULL OR deleted_at > ? THEN ?
         ELSE deleted_at
       END
       WHERE id IN (${placeholders})`,
      [date, date, ...ids],
      function onUpdate(err) {
        if (err) return reject(err);
        resolve({ removed: this.changes });
      }
    );
  });
}

/** Seçilen çalışanları yalnızca o takvim günü listede gösterme. */
export function hideWorkersForSingleCalendarDay(workerIds, date) {
  const ids = normalizePositiveIntIds(workerIds);
  if (ids.length === 0) return Promise.resolve({ hidden: 0 });
  const placeholders = ids.map(() => "?").join(",");
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT OR IGNORE INTO worker_roster_day_hide (worker_id, hide_date)
       SELECT w.id, ? FROM workers w
       WHERE w.id IN (${placeholders})`,
      [date, ...ids],
      function onRun(err) {
        if (err) return reject(err);
        resolve({ hidden: this.changes });
      }
    );
  });
}

/** Yalnızca o takvim günü ana listede gösterme; ertesi günlerde yine listelenir. */
export function hideAllVisibleWorkersForSingleCalendarDay(date) {
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT OR IGNORE INTO worker_roster_day_hide (worker_id, hide_date)
       SELECT w.id, ? FROM workers w
       WHERE (w.created_at IS NULL OR w.created_at <= ?)
         AND (w.deleted_at IS NULL OR w.deleted_at > ?)
         AND NOT EXISTS (
           SELECT 1 FROM worker_roster_day_hide h
           WHERE h.worker_id = w.id AND h.hide_date = ?
         )`,
      [date, date, date, date],
      function onRun(err) {
        if (err) return reject(err);
        resolve({ hidden: this.changes });
      }
    );
  });
}

function parseIsoDate(s) {
  const [y, m, d] = String(s).split("-").map(Number);
  return new Date(y, m - 1, d);
}

function formatIsoDate(d) {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

function addCalendarDays(iso, n) {
  const d = parseIsoDate(iso);
  d.setDate(d.getDate() + n);
  return formatIsoDate(d);
}

/** Kaynak günden sonraki her hafta içi gün (kaynak hariç, bitiş dahil). */
function weekDatesExclusiveAfter(sourceDate, endDate) {
  const out = [];
  let d = parseIsoDate(addCalendarDays(sourceDate, 1));
  const end = parseIsoDate(endDate);
  if (d > end) return out;
  while (d <= end) {
    const day = d.getDay();
    if (day !== 0 && day !== 6) out.push(formatIsoDate(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/** `frontend` productionSlots.PRODUCTION_SLOT_CUTOFF ile aynı — yeni gün 9 sütun (h*), öncesi 4 sütun (t*) */
const ROSTER_NEW_LAYOUT_CUTOFF = "2026-04-21";

function zNumRoster(n) {
  return Number(n) || 0;
}

function sumHSlotsRoster(row) {
  return (
    zNumRoster(row.h0900) +
    zNumRoster(row.h1000) +
    zNumRoster(row.h1115) +
    zNumRoster(row.h1215) +
    zNumRoster(row.h1300) +
    zNumRoster(row.h1445) +
    zNumRoster(row.h1545) +
    zNumRoster(row.h1700) +
    zNumRoster(row.h1830)
  );
}

function sumTSlotsRoster(row) {
  return zNumRoster(row.t1000) + zNumRoster(row.t1300) + zNumRoster(row.t1600) + zNumRoster(row.t1830);
}

/** `aggregateDisplaySlots` (frontend) ile uyum: tam satırdan eski 4 t */
function aggregateHourlyToLegacyTForRoster(row) {
  return {
    t1000: zNumRoster(row.t1000) + zNumRoster(row.h0900) + zNumRoster(row.h1000),
    t1300: zNumRoster(row.t1300) + zNumRoster(row.h1115) + zNumRoster(row.h1215) + zNumRoster(row.h1300),
    t1600: zNumRoster(row.t1600) + zNumRoster(row.h1445) + zNumRoster(row.h1545),
    t1830: zNumRoster(row.t1830) + zNumRoster(row.h1700) + zNumRoster(row.h1830),
  };
}

/**
 * Eski 4 t → yeni 9 h: toplam korunur, çift sayım yok (t* hedefte 0).
 * Eski gruplar: 10:00 / 11–13 / 16–16 / 17–18:30
 */
function expandLegacyTToNewHourlyRoster(t1000, t1300, t1600, t1830) {
  return {
    t1000: 0,
    t1300: 0,
    t1600: 0,
    t1830: 0,
    h0900: 0,
    h1000: zNumRoster(t1000),
    h1115: 0,
    h1215: 0,
    h1300: zNumRoster(t1300),
    h1445: 0,
    h1545: zNumRoster(t1600),
    h1700: 0,
    h1830: zNumRoster(t1830),
  };
}

/**
 * Roster hedef günü: yeni layout’ta h* gösterildiği için kaynaktan uygun sütunlara yazar;
 * eski-yeni sınırı geçen kopyalarda saat sütunlarının boş kalması önlenir.
 */
function productionSlotsForRosterTarget(targetIso, src) {
  const newTgt = String(targetIso) >= ROSTER_NEW_LAYOUT_CUTOFF;
  const sh = sumHSlotsRoster(src);
  const st = sumTSlotsRoster(src);

  const z = {
    t1000: 0, t1300: 0, t1600: 0, t1830: 0,
    h0900: 0, h1000: 0, h1115: 0, h1215: 0, h1300: 0, h1445: 0, h1545: 0, h1700: 0, h1830: 0,
  };

  if (newTgt) {
    if (sh > 0) {
      return {
        t1000: 0, t1300: 0, t1600: 0, t1830: 0,
        h0900: zNumRoster(src.h0900), h1000: zNumRoster(src.h1000), h1115: zNumRoster(src.h1115), h1215: zNumRoster(src.h1215),
        h1300: zNumRoster(src.h1300), h1445: zNumRoster(src.h1445), h1545: zNumRoster(src.h1545), h1700: zNumRoster(src.h1700), h1830: zNumRoster(src.h1830),
      };
    }
    if (st > 0) {
      return expandLegacyTToNewHourlyRoster(zNumRoster(src.t1000), zNumRoster(src.t1300), zNumRoster(src.t1600), zNumRoster(src.t1830));
    }
    return { ...z };
  }
  if (st > 0) {
    return {
      t1000: zNumRoster(src.t1000), t1300: zNumRoster(src.t1300), t1600: zNumRoster(src.t1600), t1830: zNumRoster(src.t1830),
      h0900: 0, h1000: 0, h1115: 0, h1215: 0, h1300: 0, h1445: 0, h1545: 0, h1700: 0, h1830: 0,
    };
  }
  if (sh > 0) {
    const t = aggregateHourlyToLegacyTForRoster(src);
    return {
      t1000: t.t1000, t1300: t.t1300, t1600: t.t1600, t1830: t.t1830,
      h0900: 0, h1000: 0, h1115: 0, h1215: 0, h1300: 0, h1445: 0, h1545: 0, h1700: 0, h1830: 0,
    };
  }
  return { ...z };
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve(this.changes);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

export function getDailyEntries(date) {
  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.id AS workerId,
        w.name,
        w.team,
        w.process,
        COALESCE(p.t1000, 0) AS t1000,
        COALESCE(p.t1300, 0) AS t1300,
        COALESCE(p.t1600, 0) AS t1600,
        COALESCE(p.t1830, 0) AS t1830,
        COALESCE(p.h0900, 0) AS h0900,
        COALESCE(p.h1000, 0) AS h1000,
        COALESCE(p.h1115, 0) AS h1115,
        COALESCE(p.h1215, 0) AS h1215,
        COALESCE(p.h1300, 0) AS h1300,
        COALESCE(p.h1445, 0) AS h1445,
        COALESCE(p.h1545, 0) AS h1545,
        COALESCE(p.h1700, 0) AS h1700,
        COALESCE(p.h1830, 0) AS h1830,
        COALESCE(p.ek_sayim, 0) AS ekSayim,
        COALESCE(p.ek_t1000, 0) AS ekT1000,
        COALESCE(p.ek_t1300, 0) AS ekT1300,
        COALESCE(p.ek_t1600, 0) AS ekT1600,
        COALESCE(p.ek_t1830, 0) AS ekT1830,
        COALESCE(p.ek_h0900, 0) AS ekH0900,
        COALESCE(p.ek_h1000, 0) AS ekH1000,
        COALESCE(p.ek_h1115, 0) AS ekH1115,
        COALESCE(p.ek_h1215, 0) AS ekH1215,
        COALESCE(p.ek_h1300, 0) AS ekH1300,
        COALESCE(p.ek_h1445, 0) AS ekH1445,
        COALESCE(p.ek_h1545, 0) AS ekH1545,
        COALESCE(p.ek_h1700, 0) AS ekH1700,
        COALESCE(p.ek_h1830, 0) AS ekH1830,
        COALESCE(p.note, '') AS note,
        CASE WHEN EXISTS (
          SELECT 1 FROM worker_roster_day_hide h
          WHERE h.worker_id = w.id AND h.hide_date = ?
        ) THEN 1 ELSE 0 END AS absentForDay
      FROM workers w
      LEFT JOIN production_entries p
        ON p.worker_id = w.id
        AND p.production_date = ?
      WHERE (
          (w.created_at IS NULL OR date(w.created_at) <= date(?))
          AND (w.deleted_at IS NULL OR date(w.deleted_at) > date(?))
        )
        OR (
          EXISTS (
            SELECT 1 FROM production_entries pe
            WHERE pe.worker_id = w.id AND pe.production_date = ?
          )
          AND (w.deleted_at IS NULL OR date(w.deleted_at) > date(?))
        )
      ORDER BY w.team, w.process, w.name
      `,
      [date, date, date, date, date, date],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
}

/**
 * Seçili gündeki personel listesini ileri tarihe taşır: her hedef hafta içi gün için
 * kaynak gündeki üretim rakamlarını yazar; satır yoksa oluşturur, varsa günceller.
 * 21.04.2026 sonrası hedef günlerde arayüz 9 saat sütununu (h*) okur — kaynak yalnız eski 4 sütundaysa (t*)
 * değerler h*’a dağıtılır; aksi halde hedefte saat hücreleri boş görünürdü.
 * O gün için "sahada yok" işaretini kaldırır.
 * Kimlerin aktarılacağı `getDailyEntries(sourceDate)` ile ana ekran listesiyle aynıdır.
 */
export async function copyRosterToFutureWeekdays(sourceDate, endDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(sourceDate)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate))) {
    throw new Error("Geçersiz tarih formatı");
  }
  if (parseIsoDate(sourceDate) >= parseIsoDate(endDate)) {
    throw new Error(
      "Bitiş tarihi, kaynak günden (seçili gün) sonra olmalıdır. Aynı günü seçmek aralığı boş bırakır; en az bir sonraki iş gününü kapsayın."
    );
  }
  const dates = weekDatesExclusiveAfter(sourceDate, endDate);
  if (dates.length === 0) {
    throw new Error(
      "Aktarılacak hafta içi gün yok. Bitiş tarihi, kaynak günden (seçili gün) sonra en az bir iş gününü kapsamalıdır " +
        "(ör. kaynak 28 Nisan ise bitiş en az 29 Nisan olmalıdır; aynı güne eşit bitiş aralığı boş kalır)."
    );
  }
  const dailyRows = await getDailyEntries(String(sourceDate));
  const sourceById = new Map();
  for (const r of dailyRows) {
    const id = Number(r.workerId ?? r.workerid);
    if (Number.isFinite(id) && id > 0) sourceById.set(id, r);
  }
  const ids = Array.from(sourceById.keys());

  if (ids.length === 0) {
    return { workers: 0, weekdayCount: dates.length, entriesTouched: 0, hidesCleared: 0, targetDates: dates };
  }
  const idPlaceholders = ids.map(() => "?").join(",");
  let hidesCleared = 0;
  await dbRun("BEGIN");
  try {
    for (const dayIso of dates) {
      for (const wid of ids) {
        const src = sourceById.get(wid);
        if (!src) continue;
        const s = productionSlotsForRosterTarget(dayIso, src);
        await upsertEntry({ workerId: wid, date: String(dayIso), ...s });
      }
      const hd = await dbRun(
        `DELETE FROM worker_roster_day_hide WHERE hide_date = ? AND worker_id IN (${idPlaceholders})`,
        [dayIso, ...ids]
      );
      hidesCleared += hd;
    }
    await dbRun("COMMIT");
  } catch (e) {
    await dbRun("ROLLBACK").catch(() => {});
    throw e;
  }
  /* Her hedef gün × personel için bir satır işlendi (SQLite this.changes UPSERT no-op’ta 0 dönebiliyordu) */
  return {
    workers: ids.length,
    weekdayCount: dates.length,
    entriesTouched: ids.length * dates.length,
    hidesCleared,
    /** Yazılan takvim günleri (kaynak gün hariç); arayüzde hangi günlerin dolduğu gösterilsin / seçilsin */
    targetDates: dates,
  };
}

export async function getDayProductMeta(date) {
  const row = await new Promise((resolve, reject) => {
    db.get(
      `SELECT product_name AS productName, product_model AS productModel,
              model_id AS modelId, meta_source AS metaSource
       FROM daily_product_meta WHERE production_date = ?`,
      [date],
      (err, r) => (err ? reject(err) : resolve(r))
    );
  });

  const mid = row?.modelId;
  let modelId =
    mid != null && mid !== "" && Number.isFinite(Number(mid)) ? Number(mid) : null;
  const ms = row?.metaSource != null ? String(row.metaSource) : "manual";
  let productModel = row?.productModel != null ? String(row.productModel) : "";
  let productName = row?.productName != null ? String(row.productName) : "";

  if (modelId != null) {
    const live = await dbGet(`SELECT id FROM product_models WHERE id = ?`, [modelId]);
    if (!live) {
      modelId = null;
      productModel = "";
      productName = "";
    }
  }

  // Veri giriş ekranındaki günün model kodu esas alınır (yeni modele geçişte)
  if (productModel.trim()) {
    const byCode = await dbGet(
      `SELECT id FROM product_models WHERE TRIM(LOWER(model_code)) = TRIM(LOWER(?)) LIMIT 1`,
      [productModel.trim()]
    );
    if (byCode?.id != null && Number.isFinite(Number(byCode.id))) {
      modelId = Number(byCode.id);
    }
  } else if (modelId === null) {
    const fallback = await new Promise((resolve, reject) => {
      db.get(
        `SELECT model_id AS modelId FROM daily_product_meta
         WHERE model_id IS NOT NULL AND production_date <= ?
         ORDER BY production_date DESC LIMIT 1`,
        [date],
        (err, r) => (err ? reject(err) : resolve(r))
      );
    });
    const fm = fallback?.modelId;
    if (fm != null && Number.isFinite(Number(fm))) {
      modelId = Number(fm);
    }
  }

  return {
    productName,
    productModel,
    modelId,
    metaSource: ms === "hedef" ? "hedef" : "manual",
  };
}

export function upsertDayProductMeta({ date, productName, productModel, modelId, metaSource }) {
  const name = String(productName ?? "").trim();
  const model = String(productModel ?? "").trim();
  const src = metaSource === "hedef" ? "hedef" : "manual";
  let mid =
    modelId != null && modelId !== "" && Number.isFinite(Number(modelId)) ? Number(modelId) : null;
  if (src === "manual") mid = null;
  return new Promise((resolve, reject) => {
    db.run(
      `
      INSERT INTO daily_product_meta (production_date, product_name, product_model, model_id, meta_source)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(production_date) DO UPDATE SET
        product_name = excluded.product_name,
        product_model = excluded.product_model,
        model_id = excluded.model_id,
        meta_source = excluded.meta_source
      `,
      [date, name, model, mid, src],
      (err) => {
        if (err) return reject(err);
        resolve({ productName: name, productModel: model, modelId: mid, metaSource: src });
      }
    );
  });
}

/** Tek satır — aktivite logunda tekrarı önlemek için önceki değerlerle karşılaştırma. */
export function getProductionEntrySlots(workerId, date) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT t1000, t1300, t1600, t1830, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830,
              COALESCE(ek_sayim, 0) AS ek_sayim
       FROM production_entries WHERE worker_id = ? AND production_date = ?`,
      [workerId, date],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve(null);
        const z = (n) => Number(n) || 0;
        resolve({
          t1000: z(row.t1000),
          t1300: z(row.t1300),
          t1600: z(row.t1600),
          t1830: z(row.t1830),
          h0900: z(row.h0900),
          h1000: z(row.h1000),
          h1115: z(row.h1115),
          h1215: z(row.h1215),
          h1300: z(row.h1300),
          h1445: z(row.h1445),
          h1545: z(row.h1545),
          h1700: z(row.h1700),
          h1830: z(row.h1830),
          ekSayim: z(row.ek_sayim),
        });
      }
    );
  });
}

export function upsertEntry(payload) {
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
  } = payload;
  const z = (n) => Number(n) || 0;
  return new Promise((resolve, reject) => {
    db.run(
      `
      INSERT INTO production_entries (worker_id, production_date, t1000, t1300, t1600, t1830, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(worker_id, production_date) DO UPDATE SET
        t1000 = excluded.t1000,
        t1300 = excluded.t1300,
        t1600 = excluded.t1600,
        t1830 = excluded.t1830,
        h0900 = excluded.h0900,
        h1000 = excluded.h1000,
        h1115 = excluded.h1115,
        h1215 = excluded.h1215,
        h1300 = excluded.h1300,
        h1445 = excluded.h1445,
        h1545 = excluded.h1545,
        h1700 = excluded.h1700,
        h1830 = excluded.h1830
      `,
      [
        workerId,
        date,
        z(t1000),
        z(t1300),
        z(t1600),
        z(t1830),
        z(h0900),
        z(h1000),
        z(h1115),
        z(h1215),
        z(h1300),
        z(h1445),
        z(h1545),
        z(h1700),
        z(h1830),
      ],
      (err) => {
        if (err) return reject(err);
        resolve(true);
      }
    );
  });
}

const EK_SLOT_FIELDS = [
  ["ek_t1000", "ekT1000"],
  ["ek_t1300", "ekT1300"],
  ["ek_t1600", "ekT1600"],
  ["ek_t1830", "ekT1830"],
  ["ek_h0900", "ekH0900"],
  ["ek_h1000", "ekH1000"],
  ["ek_h1115", "ekH1115"],
  ["ek_h1215", "ekH1215"],
  ["ek_h1300", "ekH1300"],
  ["ek_h1445", "ekH1445"],
  ["ek_h1545", "ekH1545"],
  ["ek_h1700", "ekH1700"],
  ["ek_h1830", "ekH1830"],
];

const MAIN_SLOT_FIELDS = [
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

/** Ek giriş saatleri kendi sütununda kalır; gönderilen ana saat değerleri de aynı satıra yazılır. */
export function upsertEkSlots({ workerId, date, slots, hours }) {
  const wid = Number(workerId);
  const src = slots && typeof slots === "object" ? slots : {};
  const hourSrc = hours && typeof hours === "object" ? hours : null;
  const z = (n) => Math.max(0, Math.floor(Number(n) || 0));
  const cols = EK_SLOT_FIELDS.map(([col]) => col);
  const vals = EK_SLOT_FIELDS.map(([, key]) => z(src[key]));
  if (hourSrc) {
    for (const col of MAIN_SLOT_FIELDS) {
      cols.push(col);
      vals.push(z(hourSrc[col]));
    }
  }
  const placeholders = cols.map(() => "?").join(", ");
  const updates = cols.map((col) => `${col} = excluded.${col}`).join(", ");
  return new Promise((resolve, reject) => {
    db.run(
      `
      INSERT INTO production_entries (worker_id, production_date, ${cols.join(", ")})
      VALUES (?, ?, ${placeholders})
      ON CONFLICT(worker_id, production_date) DO UPDATE SET
        ${updates}
      `,
      [wid, String(date), ...vals],
      (err) => {
        if (err) return reject(err);
        resolve(true);
      }
    );
  });
}

/** Sadece ek_sayim; saat dilimi upsert’leri `ek_sayim` sütununu değiştirmez. */
export function upsertEkSayim({ workerId, date, ekSayim }) {
  const wid = Number(workerId);
  const z = Math.max(0, Math.floor(Number(ekSayim) || 0));
  return new Promise((resolve, reject) => {
    db.run(
      `
      INSERT INTO production_entries (worker_id, production_date, ek_sayim)
      VALUES (?, ?, ?)
      ON CONFLICT(worker_id, production_date) DO UPDATE SET
        ek_sayim = excluded.ek_sayim
      `,
      [wid, String(date), z],
      (err) => {
        if (err) return reject(err);
        resolve(true);
      }
    );
  });
}

export function upsertWorkerNote({ workerId, date, note }) {
  return new Promise((resolve, reject) => {
    db.run(
      `
      INSERT INTO production_entries (worker_id, production_date, t1000, t1300, t1600, t1830, note)
      VALUES (?, ?, 0, 0, 0, 0, ?)
      ON CONFLICT(worker_id, production_date) DO UPDATE SET
        note = excluded.note
      `,
      [workerId, date, note ?? ""],
      (err) => {
        if (err) return reject(err);
        resolve(true);
      }
    );
  });
}

// ═══════════════════════════════════════════════════════════════
//  İKİNCİ MODEL (production_entries_b) — yardımcı fonksiyonlar
// ═══════════════════════════════════════════════════════════════

/** Günün ikinci modelini döndürür (null = ikinci model yok) */
export async function getSecondaryModelId(date) {
  const row = await dbGet(
    `SELECT secondary_model_id AS secondaryModelId FROM daily_product_meta WHERE production_date = ?`,
    [date]
  );
  if (!row?.secondaryModelId) return null;
  return Number(row.secondaryModelId);
}

/** Günün ikinci modelini ayarlar (null = kaldır) */
export function setSecondaryModelId(date, modelId) {
  const mid = modelId != null && Number.isFinite(Number(modelId)) ? Number(modelId) : null;
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO daily_product_meta (production_date, product_name, product_model, secondary_model_id)
       VALUES (?, '', '', ?)
       ON CONFLICT(production_date) DO UPDATE SET secondary_model_id = excluded.secondary_model_id`,
      [String(date), mid],
      (err) => (err ? reject(err) : resolve({ ok: true }))
    );
  });
}

/**
 * Günün ikinci model personel girişlerini döndürür.
 * YALNIZCA production_entries_b'de kaydı olan personeli getirir (INNER JOIN).
 * Personel ekleme/kaldırma için ayrı endpoint kullanılır.
 */
export function getSecondaryEntries(date, modelId) {
  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.id AS workerId,
        w.name,
        w.team,
        w.process,
        COALESCE(p.h0900, 0) AS h0900,
        COALESCE(p.h1000, 0) AS h1000,
        COALESCE(p.h1115, 0) AS h1115,
        COALESCE(p.h1215, 0) AS h1215,
        COALESCE(p.h1300, 0) AS h1300,
        COALESCE(p.h1445, 0) AS h1445,
        COALESCE(p.h1545, 0) AS h1545,
        COALESCE(p.h1700, 0) AS h1700,
        COALESCE(p.h1830, 0) AS h1830,
        COALESCE(p.ek_sayim, 0) AS ekSayim,
        COALESCE(p.note, '') AS note,
        0 AS absentForDay
      FROM production_entries_b p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.production_date = ? AND p.model_id = ?
        AND (w.deleted_at IS NULL OR date(w.deleted_at) > date(?))
      ORDER BY w.team, w.process, w.name
      `,
      [date, modelId, date],
      (err, rows) => (err ? reject(err) : resolve(rows))
    );
  });
}

/** Bir personeli ikinci modele ekler (sıfır satır oluşturur, kayıt yoksa) */
export function addWorkerToSecondary(workerId, date, modelId) {
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT OR IGNORE INTO production_entries_b
         (worker_id, production_date, model_id, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim)
       VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
      [Number(workerId), String(date), Number(modelId)],
      (err) => (err ? reject(err) : resolve(true))
    );
  });
}

/** Bir personeli ikinci modelden kaldırır (satırı siler) */
export function removeWorkerFromSecondary(workerId, date, modelId) {
  return new Promise((resolve, reject) => {
    db.run(
      `DELETE FROM production_entries_b WHERE worker_id = ? AND production_date = ? AND model_id = ?`,
      [Number(workerId), String(date), Number(modelId)],
      (err) => (err ? reject(err) : resolve(true))
    );
  });
}

/** Tek satır — aktivite logunda tekrarı önlemek için önceki değerlerle karşılaştırma. */
export function getSecondaryEntrySlots(workerId, date, modelId) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830,
              COALESCE(ek_sayim, 0) AS ek_sayim
       FROM production_entries_b WHERE worker_id = ? AND production_date = ? AND model_id = ?`,
      [workerId, date, modelId],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve(null);
        const z = (n) => Number(n) || 0;
        resolve({
          h0900: z(row.h0900), h1000: z(row.h1000), h1115: z(row.h1115),
          h1215: z(row.h1215), h1300: z(row.h1300), h1445: z(row.h1445),
          h1545: z(row.h1545), h1700: z(row.h1700), h1830: z(row.h1830),
          ekSayim: z(row.ek_sayim),
        });
      }
    );
  });
}

/** Saat dilimi upsert — ikinci model için */
export function upsertSecondaryEntry(payload) {
  const {
    workerId, date, modelId,
    h0900 = 0, h1000 = 0, h1115 = 0, h1215 = 0,
    h1300 = 0, h1445 = 0, h1545 = 0, h1700 = 0, h1830 = 0,
  } = payload;
  const z = (n) => Number(n) || 0;
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO production_entries_b
         (worker_id, production_date, model_id, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(worker_id, production_date, model_id) DO UPDATE SET
         h0900 = excluded.h0900, h1000 = excluded.h1000, h1115 = excluded.h1115,
         h1215 = excluded.h1215, h1300 = excluded.h1300, h1445 = excluded.h1445,
         h1545 = excluded.h1545, h1700 = excluded.h1700, h1830 = excluded.h1830`,
      [workerId, String(date), modelId,
       z(h0900), z(h1000), z(h1115), z(h1215), z(h1300), z(h1445), z(h1545), z(h1700), z(h1830)],
      (err) => (err ? reject(err) : resolve(true))
    );
  });
}

/** ek_sayim — ikinci model */
export function upsertSecondaryEkSayim({ workerId, date, modelId, ekSayim }) {
  const z = Math.max(0, Math.floor(Number(ekSayim) || 0));
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO production_entries_b (worker_id, production_date, model_id, ek_sayim)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(worker_id, production_date, model_id) DO UPDATE SET ek_sayim = excluded.ek_sayim`,
      [Number(workerId), String(date), Number(modelId), z],
      (err) => (err ? reject(err) : resolve(true))
    );
  });
}

/** not — ikinci model */
export function upsertSecondaryNote({ workerId, date, modelId, note }) {
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO production_entries_b (worker_id, production_date, model_id, note)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(worker_id, production_date, model_id) DO UPDATE SET note = excluded.note`,
      [Number(workerId), String(date), Number(modelId), note ?? ""],
      (err) => (err ? reject(err) : resolve(true))
    );
  });
}

/** Grup/proses bazlı basit toplam — ikinci model stage totals */
export async function getSecondarySimpleTotals(date, modelId) {
  const HOUR_SUM = `COALESCE(p.h0900,0)+COALESCE(p.h1000,0)+COALESCE(p.h1115,0)+
    COALESCE(p.h1215,0)+COALESCE(p.h1300,0)+COALESCE(p.h1445,0)+
    COALESCE(p.h1545,0)+COALESCE(p.h1700,0)+COALESCE(p.h1830,0)`;
  const DAILY_SUM = `${HOUR_SUM}+COALESCE(p.ek_sayim,0)`;

  const teamRows = await dbAll("SELECT code, label FROM teams");
  const labelByCode = Object.fromEntries((teamRows || []).map((t) => [t.code, t.label]));

  /** production_entries_b'den belirli team+process için günlük toplam */
  async function sumSecondaryForRow(teamCode, processName, arkaHalf, includeEk) {
    const mult = Number(arkaHalf) === 1 ? 0.5 : 1.0;
    const expr = includeEk ? DAILY_SUM : HOUR_SUM;
    const row = await dbGet(
      `SELECT COALESCE(SUM(${expr}), 0) AS total
       FROM production_entries_b p
       JOIN workers w ON w.id = p.worker_id
       WHERE p.production_date = ? AND p.model_id = ?
         AND TRIM(COALESCE(w.team,'')) = TRIM(COALESCE(?,''))
         AND (? = '' OR TRIM(COALESCE(w.process,'')) = TRIM(COALESCE(?,'') ))
         AND (w.created_at IS NULL OR date(w.created_at) <= date(?))
         AND (w.deleted_at IS NULL OR date(w.deleted_at) > date(?))`,
      [date, modelId, teamCode, processName, processName, date, date]
    );
    return Math.round((Number(row?.total) || 0) * mult);
  }

  // Baseline aşama satırları
  const baseRows = await dbAll(
    `SELECT sort_order AS sortOrder, team_code AS teamCode, process_name AS processName,
            COALESCE(arka_half, 0) AS arkaHalf
     FROM model_hedef_baselines WHERE model_id = ? ORDER BY sort_order ASC`,
    [modelId]
  );

  let stages = [];
  if (baseRows.length) {
    for (const r of baseRows) {
      stages.push({
        sortOrder: Number(r.sortOrder),
        teamCode: String(r.teamCode || ""),
        processName: String(r.processName || ""),
        teamLabel: labelByCode[r.teamCode] || String(r.teamCode || ""),
        total: await sumSecondaryForRow(r.teamCode, r.processName, r.arkaHalf, false),
      });
    }
  } else {
    // Baseline yoksa grup toplamı döndür
    const rows = await dbAll(
      `SELECT w.team, COALESCE(SUM(${HOUR_SUM}), 0) AS total
       FROM production_entries_b p
       JOIN workers w ON w.id = p.worker_id
       WHERE p.production_date = ? AND p.model_id = ?
         AND (w.created_at IS NULL OR date(w.created_at) <= date(?))
         AND (w.deleted_at IS NULL OR date(w.deleted_at) > date(?))
       GROUP BY w.team ORDER BY w.team`,
      [date, modelId, date, date]
    );
    stages = rows.map((r, i) => ({
      sortOrder: i,
      teamCode: String(r.team || ""),
      processName: "",
      teamLabel: labelByCode[r.team] || String(r.team || ""),
      total: Number(r.total) || 0,
    }));
  }

  // Günlük özet prosesleri — "biten" hesabı için kullanılır (ekran1b)
  const dailyRows = await dbAll(
    `SELECT sort_order AS sortOrder, team_code AS teamCode, process_name AS processName,
            COALESCE(arka_half, 0) AS arkaHalf
     FROM model_gunluk_ozet_processes WHERE model_id = ? ORDER BY sort_order ASC`,
    [modelId]
  );
  const dailySummaryStages = [];
  for (const r of dailyRows) {
    dailySummaryStages.push({
      sortOrder: Number(r.sortOrder),
      teamCode: String(r.teamCode || ""),
      processName: String(r.processName || ""),
      teamLabel: labelByCode[r.teamCode] || String(r.teamCode || ""),
      total: await sumSecondaryForRow(r.teamCode, r.processName, r.arkaHalf, true),
    });
  }

  return { stages, dailySummaryStages };
}

export function upsertEntriesBulk(entries) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run("BEGIN TRANSACTION");

      const stmt = db.prepare(
        `
        INSERT INTO production_entries (worker_id, production_date, t1000, t1300, t1600, t1830, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT(worker_id, production_date) DO UPDATE SET
          t1000 = excluded.t1000,
          t1300 = excluded.t1300,
          t1600 = excluded.t1600,
          t1830 = excluded.t1830,
          h0900 = excluded.h0900,
          h1000 = excluded.h1000,
          h1115 = excluded.h1115,
          h1215 = excluded.h1215,
          h1300 = excluded.h1300,
          h1445 = excluded.h1445,
          h1545 = excluded.h1545,
          h1700 = excluded.h1700,
          h1830 = excluded.h1830
        `
      );

      const z = (n) => Number(n) || 0;
      for (const entry of entries) {
        stmt.run([
          entry.workerId,
          entry.date,
          z(entry.t1000),
          z(entry.t1300),
          z(entry.t1600),
          z(entry.t1830),
          z(entry.h0900),
          z(entry.h1000),
          z(entry.h1115),
          z(entry.h1215),
          z(entry.h1300),
          z(entry.h1445),
          z(entry.h1545),
          z(entry.h1700),
          z(entry.h1830),
        ]);
      }

      stmt.finalize((err) => {
        if (err) {
          db.run("ROLLBACK");
          return reject(err);
        }
        db.run("COMMIT", (commitErr) => {
          if (commitErr) return reject(commitErr);
          resolve(true);
        });
      });
    });
  });
}

function getHourExpression(hourColumn = "") {
  /* Görünür dilimler: legacy t* + yeni h* grupları (09+10, 11–13, 14–15, 17+18) */
  if (hourColumn === "t1000") {
    return (
      "(COALESCE(p.t1000, 0) + COALESCE(p.h0900, 0) + COALESCE(p.h1000, 0))"
    );
  }
  if (hourColumn === "t1300") {
    return (
      "(COALESCE(p.t1300, 0) + COALESCE(p.h1115, 0) + COALESCE(p.h1215, 0) + COALESCE(p.h1300, 0))"
    );
  }
  if (hourColumn === "t1600") {
    return (
      "(COALESCE(p.t1600, 0) + COALESCE(p.h1445, 0) + COALESCE(p.h1545, 0))"
    );
  }
  if (hourColumn === "t1830") {
    return (
      "(COALESCE(p.t1830, 0) + COALESCE(p.h1700, 0) + COALESCE(p.h1830, 0))"
    );
  }
  if (hourColumn === "h0900") return "COALESCE(p.h0900, 0)";
  if (hourColumn === "h1000") return "COALESCE(p.h1000, 0)";
  if (hourColumn === "h1115") return "COALESCE(p.h1115, 0)";
  if (hourColumn === "h1215") return "COALESCE(p.h1215, 0)";
  if (hourColumn === "h1300") return "COALESCE(p.h1300, 0)";
  if (hourColumn === "h1445") return "COALESCE(p.h1445, 0)";
  if (hourColumn === "h1545") return "COALESCE(p.h1545, 0)";
  if (hourColumn === "h1700") return "COALESCE(p.h1700, 0)";
  if (hourColumn === "h1830") return "COALESCE(p.h1830, 0)";
  return PRODUCTION_SUM_SQL;
}

export function getTopWorkersAnalytics({ startDate, endDate, team = "", process = "", limit = 20, hourColumn = "" }) {
  const productionExpr = getHourExpression(hourColumn);
  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.id AS workerId,
        w.name,
        w.team,
        w.process,
        COUNT(p.id) AS activeDays,
        SUM(${productionExpr}) AS totalProduction
      FROM workers w
      JOIN production_entries p ON p.worker_id = w.id
      WHERE p.production_date BETWEEN ? AND ?
        AND (? = '' OR w.team = ?)
        AND (? = '' OR w.process = ?)
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      GROUP BY w.id, w.name, w.team, w.process
      ORDER BY totalProduction DESC, w.name ASC
      LIMIT ?
      `,
      [startDate, endDate, team, team, process, process, limit],
      (err, rows) => {
        if (err) return reject(err);
        resolve(
          rows.map((row) => ({
            ...row,
            activeDays: Number(row.activeDays) || 0,
            totalProduction: Number(row.totalProduction) || 0
          }))
        );
      }
    );
  });
}

/** Veri girişi / günlük özet «Genel tamamlanan»: hedef bölüm satırlarının minimumu */
function genelTamamlananFromHedefTotals(totals) {
  const stages = totals?.stages ?? [];
  if (!stages.length) return 0;
  return Math.max(0, Math.floor(Math.min(...stages.map((s) => Number(s.total) || 0))));
}

/** Proses seçici için benzersiz anahtar (klasik 5 satır: sortOrder; model: bölüm+proses). */
function hedefStageKey(stage) {
  const tc = String(stage?.teamCode ?? "").trim();
  const pn = String(stage?.processName ?? "").trim();
  if (tc || pn) return `${tc}|${pn}`;
  return `legacy:${Number(stage?.sortOrder) || 0}`;
}

function hedefStageLabel(stage) {
  const tc = String(stage?.teamCode ?? "").trim();
  const pn = String(stage?.processName ?? "").trim();
  const tl = String(stage?.teamLabel ?? "").trim();
  if (pn && tl) return `${tl} · ${pn}`;
  if (pn) return pn;
  if (tl) return tl;
  return `Proses ${Number(stage?.sortOrder ?? 0) + 1}`;
}

function parseHedefStageFilter(raw) {
  const key = String(raw ?? "").trim();
  if (!key) return null;
  if (key.startsWith("legacy:")) {
    const sortOrder = Number(key.slice(7));
    if (!Number.isFinite(sortOrder)) return null;
    return { key, sortOrder, teamCode: "", processName: "" };
  }
  const sep = key.indexOf("|");
  if (sep < 0) return null;
  return {
    key,
    sortOrder: null,
    teamCode: key.slice(0, sep),
    processName: key.slice(sep + 1),
  };
}

function totalForHedefStageFilter(totals, filter) {
  const stages = totals?.stages ?? [];
  if (!filter) return genelTamamlananFromHedefTotals(totals);
  const row = stages.find((s) => hedefStageKey(s) === filter.key);
  if (!row) return 0;
  return Math.max(0, Math.floor(Number(row.total) || 0));
}

async function resolveArkaHalfForTeamProcess(modelId, teamCode, processName) {
  const tc = String(teamCode ?? "").trim();
  const pn = String(processName ?? "").trim();
  if (modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0) {
    const row = await dbGet(
      `SELECT COALESCE(arka_half, 0) AS hf
       FROM model_hedef_baselines
       WHERE model_id = ? AND team_code = ? AND TRIM(COALESCE(process_name, '')) = TRIM(?)
       LIMIT 1`,
      [Number(modelId), tc, pn]
    );
    if (row) return Number(row.hf) === 1 ? 1 : 0;
  }
  const prow = await dbGet(
    `SELECT COALESCE(hedef_arka_half, 0) AS hf
     FROM processes
     WHERE TRIM(COALESCE(name, '')) = TRIM(?)
     LIMIT 1`,
    [pn]
  );
  return Number(prow?.hf) === 1 ? 1 : 0;
}

/**
 * Seçilen aralıkta iş günü bazında genel tamamlanan (günün modeline göre).
 * processName dolu: o prosesin tüm bölümlerdeki toplamı.
 * Boş: genel minimum (hedef bölüm satırları).
 * Toplamlar normal saat dilimleridir. Ek giriş yalnızca Ekran 1 genel ilerleme ve Günlük Özet’tedir.
 */
export async function getGenelTamamlananDailyTrend(startDate, endDate, options = {}) {
  const sd = String(startDate ?? "").trim();
  const ed = String(endDate ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sd) || !/^\d{4}-\d{2}-\d{2}$/.test(ed)) {
    throw new Error("Geçersiz tarih aralığı");
  }
  if (sd > ed) throw new Error("Başlangıç bitişten sonra olamaz");

  const processName = String(options?.processName ?? "").trim();
  const useProcessFilter = Boolean(processName);
  const stageFilter = useProcessFilter ? null : parseHedefStageFilter(options?.stageKey);

  const weekdays = eachWeekdayIsoInRange(sd, ed);
  const metaRows = await dbAll(
    `SELECT production_date AS d, model_id AS modelId
     FROM daily_product_meta WHERE production_date BETWEEN ? AND ?`,
    [sd, ed]
  );
  const modelByDate = Object.fromEntries(
    (metaRows || []).map((r) => [String(r.d), r.modelId != null ? Number(r.modelId) : null])
  );

  const daily = [];
  for (const d of weekdays) {
    const mid = modelByDate[d] ?? null;
    let genelTamamlanan = 0;
    if (useProcessFilter) {
      genelTamamlanan = Math.max(
        0,
        Math.floor(await sumProductionForProcessName(d, d, processName, mid))
      );
    } else {
      let totals;
      try {
        totals = await getHedefTakipStageTotals(d, d, mid);
      } catch {
        totals = { stages: [], dailySummaryStages: [] };
      }
      genelTamamlanan = totalForHedefStageFilter(totals, stageFilter);
    }
    daily.push({
      date: d,
      genelTamamlanan,
      modelId: mid,
    });
  }

  const total = daily.reduce((s, x) => s + x.genelTamamlanan, 0);
  const daysWithData = daily.filter((x) => x.genelTamamlanan > 0).length;
  const workdayCount = weekdays.length;
  const avgPerDay = daysWithData > 0 ? Math.round(total / daysWithData) : 0;

  return {
    startDate: sd,
    endDate: ed,
    processName: useProcessFilter ? processName : "",
    stageKey: stageFilter?.key ?? "",
    includesEkSayim: false,
    daily,
    summary: { total, avgPerDay, daysWithData, workdayCount },
  };
}

export function getDailyTrendAnalytics({ startDate, endDate, team = "", process = "", hourColumn = "" }) {
  const productionExpr = getHourExpression(hourColumn);
  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        p.production_date AS productionDate,
        SUM(${productionExpr}) AS totalProduction
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.production_date BETWEEN ? AND ?
        AND (? = '' OR w.team = ?)
        AND (? = '' OR w.process = ?)
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      GROUP BY p.production_date
      ORDER BY p.production_date ASC
      `,
      [startDate, endDate, team, team, process, process],
      (err, rows) => {
        if (err) return reject(err);
        resolve(
          rows.map((row) => ({
            ...row,
            totalProduction: Number(row.totalProduction) || 0
          }))
        );
      }
    );
  });
}

export function getWorkerDailyAnalytics({ startDate, endDate, team = "", process = "", hourColumn = "" }) {
  const productionExpr = getHourExpression(hourColumn);
  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        p.production_date AS productionDate,
        w.id AS workerId,
        w.name,
        w.team,
        w.process,
        (${productionExpr}) AS production
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.production_date BETWEEN ? AND ?
        AND (? = '' OR w.team = ?)
        AND (? = '' OR w.process = ?)
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      ORDER BY p.production_date ASC, production DESC, w.name ASC
      `,
      [startDate, endDate, team, team, process, process],
      (err, rows) => {
        if (err) return reject(err);
        resolve(
          rows.map((row) => ({
            ...row,
            production: Number(row.production) || 0
          }))
        );
      }
    );
  });
}

export function getRangeStageTotals(startDate, endDate) {
  return new Promise((resolve, reject) => {
    db.all("SELECT code, label FROM teams", [], (e1, teamRows) => {
      if (e1) return reject(e1);
      const sorted = (teamRows || []).slice().sort((a, b) =>
        String(a.label).localeCompare(String(b.label), "tr", { sensitivity: "base" })
      );
      const codes = sorted.length ? sorted.map((r) => r.code) : ["SAG_ON", "SOL_ON", "YAKA_HAZIRLIK", "ARKA_HAZIRLIK", "BITIM", "ADET"];
      const totals = Object.fromEntries(codes.map((c) => [c, 0]));
      db.all(
        `
        SELECT
          w.team,
          SUM(
            ${HEDEF_PRODUCTION_LINE_SQL}
          ) AS total
        FROM production_entries p
        JOIN workers w ON w.id = p.worker_id
        WHERE p.production_date BETWEEN ? AND ?
          AND (w.created_at IS NULL OR w.created_at <= p.production_date)
          AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
        GROUP BY w.team
        `,
        [startDate, endDate],
        (err, rows) => {
          if (err) return reject(err);
          for (const row of rows) {
            if (row.team in totals) totals[row.team] = Number(row.total) || 0;
          }
          resolve(totals);
        }
      );
    });
  });
}

const LEGACY_HEDEF_LABELS = ["Sağ ön", "Sol ön", "Yaka hazırlık", "Arka hazırlık", "Bitim"];

function hedefLineSumSql(includeEk = false) {
  return progressLineSql(includeEk);
}

/** Tek bölüm+proses satırı için tarih aralığı üretim toplamı (0.5 çarpan opsiyonel).
 *  modelId verilirse yalnızca o modele atanmış günler sayılır; araya giren başka modelin günleri karışmaz.
 */
async function sumProductionForBaselineRow(startDate, endDate, teamCode, processName, halfFlag, includeEk = false, modelId = null) {
  const line = hedefLineSumSql(includeEk);
  const hf = Number(halfFlag) === 1 ? 1 : 0;
  const mid =
    modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0 ? Number(modelId) : null;
  const modelSql = mid
    ? `AND EXISTS (
        SELECT 1 FROM daily_product_meta dm
        WHERE dm.production_date = p.production_date AND dm.model_id = ?
      )`
    : "";
  const params = mid
    ? [hf, startDate, endDate, mid, teamCode, processName]
    : [hf, startDate, endDate, teamCode, processName];
  const row = await dbGet(
    `
    SELECT COALESCE(SUM((CASE WHEN ? = 1 THEN 0.5 ELSE 1.0 END) * (${line})), 0) AS total
    FROM production_entries p
    JOIN workers w ON w.id = p.worker_id
    WHERE p.production_date BETWEEN ? AND ?
      ${modelSql}
      AND w.team = ?
      AND TRIM(COALESCE(w.process,'')) = TRIM(?)
      AND (w.created_at IS NULL OR w.created_at <= p.production_date)
      AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
    `,
    params
  );
  return Number(row?.total) || 0;
}

/** Proses adına göre tüm bölümlerdeki üretim toplamı (normal saatler; ek giriş yok). */
async function sumProductionForProcessName(startDate, endDate, processName, modelId) {
  const line = hedefLineSumSql(false);
  const pn = String(processName ?? "").trim();
  const mid =
    modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0 ? Number(modelId) : null;
  const row = await dbGet(
    mid != null
      ? `
    SELECT COALESCE(SUM(
      (CASE WHEN COALESCE(mhb.arka_half, pr.hedef_arka_half, 0) = 1 THEN 0.5 ELSE 1.0 END) * (${line})
    ), 0) AS total
    FROM production_entries p
    JOIN workers w ON w.id = p.worker_id
    LEFT JOIN processes pr ON TRIM(COALESCE(pr.name, '')) = TRIM(COALESCE(w.process, ''))
    LEFT JOIN model_hedef_baselines mhb
      ON mhb.model_id = ? AND mhb.team_code = w.team
      AND TRIM(COALESCE(mhb.process_name, '')) = TRIM(COALESCE(w.process, ''))
    WHERE p.production_date BETWEEN ? AND ?
      AND TRIM(COALESCE(w.process, '')) = TRIM(?)
      AND (w.created_at IS NULL OR w.created_at <= p.production_date)
      AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
    `
      : `
    SELECT COALESCE(SUM(
      (CASE WHEN COALESCE(pr.hedef_arka_half, 0) = 1 THEN 0.5 ELSE 1.0 END) * (${line})
    ), 0) AS total
    FROM production_entries p
    JOIN workers w ON w.id = p.worker_id
    LEFT JOIN processes pr ON TRIM(COALESCE(pr.name, '')) = TRIM(COALESCE(w.process, ''))
    WHERE p.production_date BETWEEN ? AND ?
      AND TRIM(COALESCE(w.process, '')) = TRIM(?)
      AND (w.created_at IS NULL OR w.created_at <= p.production_date)
      AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
    `,
    mid != null ? [mid, startDate, endDate, pn] : [startDate, endDate, pn]
  );
  return Number(row?.total) || 0;
}

/** Hedef Takip: { stages: [{ sortOrder, teamCode, processName, teamLabel, total }] }
 *  modelId yok: prosesler tablosundaki hedef_* eşlemesi (klasik 5 satır).
 *  modelId var: modeldeki sıralı bölüm satırları (1…N).
 */
export async function getHedefTakipStageTotals(startDate, endDate, modelId, options = {}) {
  const stageEk = options.stageEk === true;
  const dailyEk = options.dailyEk !== false;
  const line = hedefLineSumSql(stageEk);
  const mult = "(CASE WHEN COALESCE(pr.hedef_arka_half, 0) = 1 THEN 0.5 ELSE 1.0 END)";
  if (!modelId) {
    const row = await dbGet(
      `
      SELECT
        COALESCE(SUM(CASE WHEN pr.hedef_metric = 'SAG_ON' AND w.team = pr.hedef_team THEN ${mult} * (${line}) ELSE 0 END), 0) AS sag_on,
        COALESCE(SUM(CASE WHEN pr.hedef_metric = 'SOL_ON' AND w.team = pr.hedef_team THEN ${mult} * (${line}) ELSE 0 END), 0) AS sol_on,
        COALESCE(SUM(CASE WHEN pr.hedef_metric = 'YAKA_HAZIRLIK' AND w.team = pr.hedef_team THEN ${mult} * (${line}) ELSE 0 END), 0) AS yaka,
        COALESCE(SUM(CASE WHEN pr.hedef_metric = 'ARKA_HAZIRLIK' AND w.team = pr.hedef_team THEN ${mult} * (${line}) ELSE 0 END), 0) AS arka,
        COALESCE(SUM(CASE WHEN pr.hedef_metric = 'BITIM' AND w.team = pr.hedef_team THEN ${mult} * (${line}) ELSE 0 END), 0) AS bitim
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      LEFT JOIN processes pr ON TRIM(COALESCE(pr.name, '')) = TRIM(COALESCE(w.process, ''))
      WHERE p.production_date BETWEEN ? AND ?
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      `,
      [startDate, endDate]
    );
    const nums = [
      Number(row?.sag_on) || 0,
      Number(row?.sol_on) || 0,
      Number(row?.yaka) || 0,
      Number(row?.arka) || 0,
      Number(row?.bitim) || 0,
    ];
    return {
      stages: LEGACY_HEDEF_LABELS.map((teamLabel, i) => ({
        sortOrder: i,
        teamCode: "",
        processName: "",
        teamLabel,
        total: nums[i],
      })),
      dailySummaryStages: [],
    };
  }

  const baseRows = await dbAll(
    `SELECT sort_order AS sortOrder, team_code AS teamCode, process_name AS processName,
            COALESCE(arka_half, 0) AS arkaHalf
     FROM model_hedef_baselines WHERE model_id = ? ORDER BY sort_order ASC`,
    [modelId]
  );
  if (!baseRows.length) {
    // Modelin henüz bölüm satırı yoksa eski (hedef_metric) yaklaşımına düş
    return getHedefTakipStageTotals(startDate, endDate, null, options);
  }
  const teamRows = await dbAll("SELECT code, label FROM teams");
  const labelByCode = Object.fromEntries((teamRows || []).map((t) => [t.code, t.label]));

  const stages = [];
  for (const r of baseRows) {
    const total = await sumProductionForBaselineRow(
      startDate,
      endDate,
      r.teamCode,
      r.processName,
      Number(r.arkaHalf) === 1,
      stageEk,
      modelId
    );
    stages.push({
      sortOrder: Number(r.sortOrder) || 0,
      teamCode: String(r.teamCode || ""),
      processName: String(r.processName || ""),
      teamLabel: labelByCode[r.teamCode] || String(r.teamCode || ""),
      total,
    });
  }

  const dailyRows = await dbAll(
    `SELECT sort_order AS sortOrder, team_code AS teamCode, process_name AS processName,
            COALESCE(arka_half, 0) AS arkaHalf
     FROM model_gunluk_ozet_processes WHERE model_id = ? ORDER BY sort_order ASC`,
    [modelId]
  );
  const dailySummaryStages = [];
  for (const r of dailyRows) {
    const total = await sumProductionForBaselineRow(
      startDate,
      endDate,
      r.teamCode,
      r.processName,
      Number(r.arkaHalf) === 1,
      dailyEk,
      modelId
    );
    dailySummaryStages.push({
      sortOrder: Number(r.sortOrder) || 0,
      teamCode: String(r.teamCode || ""),
      processName: String(r.processName || ""),
      teamLabel: labelByCode[r.teamCode] || String(r.teamCode || ""),
      total,
    });
  }

  return { stages, dailySummaryStages };
}

/** Kümülatif toplam için bitiş: referans gün ile oturumda veri girilmiş en ileri günün büyük olanı */
async function getModelCumulativeRangeEnd(modelId, rangeStart, referenceDate) {
  const ref = String(referenceDate);
  const start = String(rangeStart);
  if (ref < start) return ref;

  const candidates = [ref];

  if (modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0) {
    const mid = Number(modelId);
    const metaRow = await dbGet(
      `SELECT MAX(production_date) AS d FROM daily_product_meta
       WHERE model_id = ? AND production_date >= ?`,
      [mid, start]
    );
    if (metaRow?.d) candidates.push(String(metaRow.d));

    const prodRow = await dbGet(
      `SELECT MAX(p.production_date) AS d
       FROM production_entries p
       INNER JOIN daily_product_meta m ON m.production_date = p.production_date AND m.model_id = ?
       WHERE p.production_date >= ?`,
      [mid, start]
    );
    if (prodRow?.d) candidates.push(String(prodRow.d));
  } else {
    const row = await dbGet(
      `SELECT MAX(production_date) AS d FROM production_entries WHERE production_date >= ?`,
      [start]
    );
    if (row?.d) candidates.push(String(row.d));
  }

  return candidates.sort().pop() ?? ref;
}

function findBottleneckStageIndex(stages) {
  const list = stages ?? [];
  if (list.length === 0) return 0;
  let idx = 0;
  let minVal = Infinity;
  for (let i = 0; i < list.length; i++) {
    const v = Number(list[i]?.total) || 0;
    if (v < minVal) {
      minVal = v;
      idx = i;
    }
  }
  return idx;
}

/** Ekran 1: model hedefi (Takipsan) + üretim takip verisi (etkileyen/darboğaz proses) */
export async function getEkran1GenelIlerleme(date, modelId) {
  const mid =
    modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0
      ? Number(modelId)
      : null;

  let target = 0;
  let hasModelTarget = false;
  let dataStartDate = null;

  const day = await getUtuPaketDay(date);
  const paketHedef = Math.max(
    0,
    Math.floor(Number(day.packagingTarget) || Number(day.takipsan?.orderQuantity) || 0)
  );

  if (mid) {
    const modelRow = await dbGet(
      `SELECT target_quantity, session_start_date FROM product_models WHERE id = ?`,
      [mid]
    );
    if (modelRow) {
      target = Math.max(0, Math.floor(Number(modelRow.target_quantity) || 0));
      hasModelTarget = target > 0;
      if (modelRow.session_start_date) {
        dataStartDate = String(modelRow.session_start_date);
      }
    }
  }

  // Birleştirilmiş sevkiyat hedefi (Takipsan sync) model hedefinden büyükse esas alınır
  if (paketHedef > 0) {
    target = Math.max(target, paketHedef);
    if (target === paketHedef && paketHedef > 0) {
      hasModelTarget = hasModelTarget || Boolean(day.takipsan?.syncedAt);
    }
  }

  if (mid && !dataStartDate) {
    const row = await dbGet(
      `SELECT MIN(production_date) AS d FROM daily_product_meta WHERE model_id = ?`,
      [mid]
    );
    dataStartDate = row?.d ? String(row.d) : null;
  }
  if (!dataStartDate) {
    const row = await dbGet(`SELECT MIN(production_date) AS d FROM production_entries`);
    dataStartDate = row?.d ? String(row.d) : String(date);
  }

  const rangeStart = dataStartDate <= date ? dataStartDate : String(date);
  const rangeEnd = await getModelCumulativeRangeEnd(mid, rangeStart, date);
  const ekOpts = { stageEk: true, dailyEk: true };
  const cumulative = await getHedefTakipStageTotals(rangeStart, rangeEnd, mid, ekOpts);
  const todayRes = await getHedefTakipStageTotals(date, date, mid, ekOpts);

  const cStages = cumulative.stages ?? [];
  const tStages = todayRes.stages ?? [];
  const cDailyStages = cumulative.dailySummaryStages ?? [];
  const tDailyStages = todayRes.dailySummaryStages ?? [];

  const bottleneckIdx = findBottleneckStageIndex(cStages);

  // Kümülatif "biten": darboğaz bölüm aşamasını esas al; yoksa özet proseslerin toplamı.
  const totalCompleted = cStages.length && bottleneckIdx < cStages.length
    ? Math.max(0, Math.floor(Number(cStages[bottleneckIdx]?.total) || 0))
    : cDailyStages.length
      ? Math.max(0, Math.floor(cDailyStages.reduce((s, r) => s + (Number(r.total) || 0), 0)))
      : 0;

  // "Bugün Tamamlanan": darboğaz bölüm aşamasını esas al (tStages[bottleneckIdx]).
  // dailySummaryStages toplamı farklı proseslerin birikimidir — "biten" sayısı değil.
  const todayProduced = tStages.length && bottleneckIdx < tStages.length
    ? Math.max(0, Math.floor(Number(tStages[bottleneckIdx]?.total) || 0))
    : tDailyStages.length
      ? Math.max(0, Math.floor(tDailyStages.reduce((s, r) => s + (Number(r.total) || 0), 0)))
      : 0;

  const aff = cStages[bottleneckIdx];
  return {
    date: String(date),
    target,
    hasModelTarget,
    hasUtuPaketTarget: !hasModelTarget && target > 0,
    totalCompleted,
    todayProduced,
    dataStartDate: rangeStart,
    dataEndDate: rangeEnd,
    /** Alt proses barları: kümülatif (biten) + bugünkü üretim */
    stages: cStages,
    dailySummaryStages: cDailyStages,
    todayStages: tStages,
    affectingStage: aff
      ? {
          sortOrder: Number(aff.sortOrder) || 0,
          teamLabel: String(aff.teamLabel || ""),
          processName: String(aff.processName || ""),
        }
      : null,
  };
}

function eachWeekdayIsoInRange(startIso, endIso) {
  const parse = (s) => {
    const [y, m, d] = String(s).split("-").map(Number);
    return new Date(y, m - 1, d);
  };
  const out = [];
  let d = parse(startIso);
  const end = parse(endIso);
  if (d > end) return out;
  while (d <= end) {
    const day = d.getDay();
    if (day !== 0 && day !== 6) {
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const da = String(d.getDate()).padStart(2, "0");
      out.push(`${y}-${mo}-${da}`);
    }
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  }
  return out;
}

function formatSessionConflictMessage(conflicts, scopeLabel) {
  if (!conflicts.length) return "";
  const byModel = new Map();
  for (const c of conflicts) {
    const label = c.modelCode
      ? `${c.modelCode}${c.productName ? ` — ${c.productName}` : ""}`
      : `Model #${c.modelId}`;
    if (!byModel.has(label)) byModel.set(label, []);
    byModel.get(label).push(c.productionDate);
  }
  const parts = [];
  for (const [label, dates] of byModel) {
    const sorted = [...dates].sort();
    const show =
      sorted.length <= 5
        ? sorted.join(", ")
        : `${sorted.slice(0, 3).join(", ")} … (+${sorted.length - 3} gün)`;
    parts.push(`${label}: ${show}`);
  }
  return `${scopeLabel} tarih aralığında başka modele atanmış günler var. Çakışan modeli düzenleyip aralığı daraltın ve «Günlere uygula» deyin: ${parts.join("; ")}`;
}

/** Seçili aralık dışında kalan bu modele ait oturum günlerini kaldırır (aralık daraltma). */
async function clearModelSessionOutsideRange({ modelId, startDate, endDate, scope }) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) return 0;
  const keepSet = new Set(eachWeekdayIsoInRange(startDate, endDate));
  const table = scope === "utuPaket" ? "utu_paket_meta" : "daily_product_meta";
  const hedefOnly = scope === "production" ? " AND meta_source = 'hedef'" : "";
  const rows = await dbAll(
    `SELECT production_date AS d FROM ${table} WHERE model_id = ?${hedefOnly}`,
    [mid]
  );
  const toRemove = (rows || []).map((r) => String(r.d)).filter((d) => d && !keepSet.has(d));
  if (!toRemove.length) return 0;
  const ph = toRemove.map(() => "?").join(",");
  return dbRun(
    `DELETE FROM ${table} WHERE model_id = ? AND production_date IN (${ph})${hedefOnly}`,
    [mid, ...toRemove]
  );
}

export async function findModelSessionConflicts({ modelId, startDate, endDate, scope }) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) return [];
  const dates = eachWeekdayIsoInRange(startDate, endDate);
  if (!dates.length) return [];
  const table = scope === "utuPaket" ? "utu_paket_meta" : "daily_product_meta";
  const placeholders = dates.map(() => "?").join(",");
  const rows = await dbAll(
    `SELECT m.production_date AS productionDate, m.model_id AS modelId,
            pm.model_code AS modelCode, pm.product_name AS productName
     FROM ${table} m
     INNER JOIN product_models pm ON pm.id = m.model_id
     WHERE m.production_date IN (${placeholders})
       AND m.model_id IS NOT NULL
       AND m.model_id != ?`,
    [...dates, mid]
  );
  return (rows || []).map((r) => ({
    productionDate: String(r.productionDate),
    modelId: Number(r.modelId),
    modelCode: String(r.modelCode || ""),
    productName: String(r.productName || ""),
  }));
}

export async function applyHedefSessionToDailyMeta({ modelId, startDate, endDate, productName, productModel }) {
  const name = String(productName ?? "").trim();
  const model = String(productModel ?? "").trim();
  const mid = Number(modelId);
  const sd = String(startDate).trim();
  if (!Number.isFinite(mid) || mid < 1) {
    throw new Error("Geçersiz model");
  }
  const dates = eachWeekdayIsoInRange(startDate, endDate);
  const upsertSql = `
    INSERT INTO daily_product_meta (production_date, product_name, product_model, model_id, meta_source)
    VALUES (?, ?, ?, ?, 'hedef')
    ON CONFLICT(production_date) DO UPDATE SET
      product_name = excluded.product_name,
      product_model = excluded.product_model,
      model_id = excluded.model_id,
      meta_source = 'hedef'
  `;
  await dbRun("BEGIN TRANSACTION");
  try {
    const datesCleared = await clearModelSessionOutsideRange({
      modelId: mid,
      startDate,
      endDate,
      scope: "production",
    });
    await dbRun(`UPDATE product_models SET session_start_date = ? WHERE id = ?`, [sd, mid]);
    let datesUpdated = 0;
    let datesSkipped = 0;
    for (const d of dates) {
      const prev = await dbGet(
        `SELECT model_id AS modelId FROM daily_product_meta WHERE production_date = ?`,
        [d]
      );
      const prevModelId =
        prev?.modelId != null && Number.isFinite(Number(prev.modelId)) ? Number(prev.modelId) : null;
      if (prevModelId != null && prevModelId !== mid) {
        datesSkipped += 1;
        continue;
      }
      await dbRun(upsertSql, [d, name, model, mid]);
      datesUpdated += 1;
    }
    await dbRun("COMMIT");
    return { ok: true, datesUpdated, datesCleared, datesSkipped };
  } catch (e) {
    await dbRun("ROLLBACK").catch(() => {});
    throw e;
  }
}

/** Takipsan bağlantısı: sipariş kodu veya sevkiyat ID (etiket tek başına bağlantı sayılmaz) */
export function isProductModelTakipsanLinked(row) {
  if (!row || typeof row !== "object") return false;
  return Boolean(
    String(row.takipsanOrderCode || row.takipsan_order_code || "").trim() ||
      String(row.primaryConsignmentId || row.primary_consignment_id || "").trim() ||
      String(row.secondaryConsignmentId || row.secondary_consignment_id || "").trim()
  );
}

async function getProductModelPackagingInfo(modelId) {
  const row = await dbGet(
    `SELECT target_quantity AS targetQuantity,
            takipsan_order_code AS takipsanOrderCode,
            primary_consignment_id AS primaryConsignmentId,
            secondary_consignment_id AS secondaryConsignmentId
     FROM product_models WHERE id = ?`,
    [Number(modelId)]
  );
  if (!row) return { target: 0, isTakipsanLinked: false };
  return {
    target: Math.max(0, Math.floor(Number(row.targetQuantity) || 0)),
    isTakipsanLinked: isProductModelTakipsanLinked(row),
  };
}

/** Manuel model hedefini utu_paket_meta.packaging_target ile senkronlar; eski Takipsan kalıntısını temizler */
export async function syncUtuPaketPackagingTargetForModel(modelId, targetQuantity, { isTakipsanLinked } = {}) {
  const mid = Number(modelId);
  const t = Math.max(0, Math.floor(Number(targetQuantity) || 0));
  if (!Number.isFinite(mid) || mid < 1) return;
  if (isTakipsanLinked) {
    await dbRun(
      `UPDATE utu_paket_meta SET packaging_target = ?
       WHERE model_id = ? AND (takipsan_synced_at IS NULL OR takipsan_synced_at = '')`,
      [t, mid]
    );
    return;
  }
  await dbRun(
    `UPDATE utu_paket_meta SET
       packaging_target = ?,
       takipsan_synced_at = NULL,
       takipsan_order_code = '',
       takipsan_package_count = 0,
       takipsan_packages_json = NULL
     WHERE model_id = ?`,
    [t, mid]
  );
  const dateRows = await dbAll(
    `SELECT production_date AS productionDate FROM utu_paket_meta WHERE model_id = ?`,
    [mid]
  );
  for (const row of dateRows || []) {
    const d = String(row.productionDate || "").trim();
    if (!d) continue;
    await purgeUtuPaketTakipsanMetaOnly(d);
    if (t > 0) {
      await dbRun(`UPDATE utu_paket_meta SET packaging_target = ? WHERE production_date = ?`, [t, d]);
    }
  }
}

/** Günün paketleme verisini sıfırlar (Takipsan + slot + beden) — yeni model/tarih atamasında */
async function resetUtuPaketPackagingDay(date) {
  const d = String(date || "").trim();
  if (!d) return;
  const slotKeys = [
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
  await dbRun(
    `UPDATE utu_paket_meta SET
       takipsan_synced_at = NULL,
       takipsan_order_code = '',
       takipsan_package_count = 0,
       takipsan_packages_json = NULL
     WHERE production_date = ?`,
    [d]
  );
  const zeros = slotKeys.map(() => 0);
  await dbRun(
    `INSERT INTO utu_paket_slots (
      production_date, stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim
    ) VALUES (?, 'paketleme', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(production_date, stage) DO UPDATE SET
      h0900 = 0, h1000 = 0, h1115 = 0, h1215 = 0, h1300 = 0,
      h1445 = 0, h1545 = 0, h1700 = 0, h1830 = 0, ek_sayim = 0`,
    [d, ...zeros]
  );
  await dbRun(`DELETE FROM utu_paket_beden WHERE production_date = ?`, [d]);
  await dbRun(`DELETE FROM utu_paket_slot_beden WHERE production_date = ?`, [d]);
}

/** Yalnızca paketleme saat slotlarını sıfırlar; ek_sayim ve beden korunur */
async function clearTakipsanGhostPaketlemeHourlySlots(date) {
  const d = String(date || "").trim();
  if (!d) return;
  await purgeUtuPaketTakipsanMetaOnly(d);
  await dbRun(
    `UPDATE utu_paket_slots SET
       h0900 = 0, h1000 = 0, h1115 = 0, h1215 = 0, h1300 = 0,
       h1445 = 0, h1545 = 0, h1700 = 0, h1830 = 0
     WHERE production_date = ? AND stage = 'paketleme'`,
    [d]
  );
}

/** Yalnızca Takipsan meta alanlarını temizler — manuel slot/beden korunur */
async function purgeUtuPaketTakipsanMetaOnly(date) {
  const d = String(date || "").trim();
  if (!d) return;
  await dbRun(
    `UPDATE utu_paket_meta SET
       takipsan_synced_at = NULL,
       takipsan_order_code = '',
       takipsan_package_count = 0,
       takipsan_packages_json = NULL
     WHERE production_date = ?`,
    [d]
  );
}

function dayHasManualPackagingData(day) {
  const slotKeys = [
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
  const slotSum = slotKeys.reduce(
    (s, k) => s + Math.max(0, Math.floor(Number(day?.stages?.paketleme?.[k]) || 0)),
    0
  );
  const ekSayim = Math.max(0, Math.floor(Number(day?.stageEkSayim?.paketleme) || 0));
  const bedenSum = Object.values(day?.beden || {}).reduce(
    (s, v) => s + Math.max(0, Math.floor(Number(v) || 0)),
    0
  );
  if (paketlemeSlotBedenHasData(day?.paketlemeSlotBeden)) return true;
  if (paketlemeEkBedenHasData(day?.paketlemeEkBeden)) return true;
  return slotSum + ekSayim + bedenSum > 0;
}

/** @deprecated purgeUtuPaketTakipsanMetaOnly veya resetUtuPaketPackagingDay kullanın */
async function purgeManualUtuPaketTakipsanArtifacts(date) {
  return purgeUtuPaketTakipsanMetaOnly(date);
}

/** Gün verisine modele bağlı hedefi uygular (manuel modelde eski Takipsan hedefini ezer) */
export async function enrichUtuPaketDayWithModelTarget(day) {
  if (!day || typeof day !== "object") return day;
  const mid = day.utuPaketModel?.modelId;
  if (!mid || !Number.isFinite(Number(mid))) {
    day.manualPackaging = false;
    return day;
  }

  const slotKeys = [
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
  const sizeCodes = ["XS", "S", "M", "L", "XL"];

  const { target: modelTarget, isTakipsanLinked } = await getProductModelPackagingInfo(mid);
  day.manualPackaging = !isTakipsanLinked;

  if (!isTakipsanLinked) {
    const { dates: cleanedDates } = await cleanupManualModelTakipsanArtifacts(mid);
    if (cleanedDates.includes(day.date)) {
      day.stages = {
        ...(day.stages || {}),
        paketleme: Object.fromEntries(slotKeys.map((k) => [k, 0])),
      };
      const ekSayim = Math.max(0, Math.floor(Number(day.stageEkSayim?.paketleme) || 0));
      day.packagingTarget = modelTarget;
      day.takipsan = {
        packageCount: 0,
        readCount: ekSayim,
        orderQuantity: modelTarget,
        orderCode: "",
        syncedAt: null,
        packages: [],
      };
      return day;
    }
  }

  let packagingTarget = Math.max(
    0,
    Math.floor(Number(day.packagingTarget) || Number(day.takipsan?.orderQuantity) || 0)
  );
  const hasDayTakipsanSync = Boolean(day.takipsan?.syncedAt);

  if (modelTarget > 0) {
    if (!isTakipsanLinked || !hasDayTakipsanSync) {
      packagingTarget = modelTarget;
    } else {
      packagingTarget = Math.max(packagingTarget, modelTarget);
    }
  }

  day.packagingTarget = packagingTarget;

  if (!isTakipsanLinked) {
    const slotSum = slotKeys.reduce(
      (s, k) => s + Math.max(0, Math.floor(Number(day.stages?.paketleme?.[k]) || 0)),
      0
    );
    const ekSayim = Math.max(0, Math.floor(Number(day.stageEkSayim?.paketleme) || 0));

    day.takipsan = {
      packageCount: 0,
      readCount: slotSum + ekSayim,
      orderQuantity: packagingTarget,
      orderCode: "",
      syncedAt: null,
      packages: [],
    };
  } else {
    day.takipsan = {
      ...(day.takipsan || {}),
      orderQuantity: packagingTarget,
    };
  }

  return day;
}

/** Ütü–paket ve Ekran5: seçili günlere model ata (veri girişinden bağımsız) */
export async function applyUtuPaketSessionToMeta({ modelId, startDate, endDate, productName, productModel }) {
  const name = String(productName ?? "").trim();
  const model = String(productModel ?? "").trim();
  const mid = Number(modelId);
  const start = String(startDate).trim();
  if (!Number.isFinite(mid) || mid < 1) {
    throw new Error("Geçersiz model");
  }
  const { target: packagingTarget, isTakipsanLinked } = await getProductModelPackagingInfo(mid);
  const dates = eachWeekdayIsoInRange(startDate, endDate);
  const upsertManualSql = `
    INSERT INTO utu_paket_meta (production_date, packaging_target, model_id, product_name, product_model, model_reference_date)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(production_date) DO UPDATE SET
      model_id = excluded.model_id,
      product_name = excluded.product_name,
      product_model = excluded.product_model,
      model_reference_date = excluded.model_reference_date,
      packaging_target = excluded.packaging_target,
      takipsan_synced_at = NULL,
      takipsan_order_code = '',
      takipsan_package_count = 0,
      takipsan_packages_json = NULL
  `;
  const upsertTakipsanSql = `
    INSERT INTO utu_paket_meta (production_date, packaging_target, model_id, product_name, product_model, model_reference_date)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(production_date) DO UPDATE SET
      model_id = excluded.model_id,
      product_name = excluded.product_name,
      product_model = excluded.product_model,
      model_reference_date = excluded.model_reference_date,
      packaging_target = CASE
        WHEN utu_paket_meta.takipsan_synced_at IS NOT NULL AND utu_paket_meta.takipsan_synced_at != ''
        THEN utu_paket_meta.packaging_target
        ELSE excluded.packaging_target
      END,
      takipsan_synced_at = NULL,
      takipsan_order_code = '',
      takipsan_package_count = 0,
      takipsan_packages_json = NULL
  `;
  const upsertSql = isTakipsanLinked ? upsertTakipsanSql : upsertManualSql;
  await dbRun("BEGIN TRANSACTION");
  try {
    const datesCleared = await clearModelSessionOutsideRange({
      modelId: mid,
      startDate,
      endDate,
      scope: "utuPaket",
    });
    await dbRun(`UPDATE product_models SET utu_paket_session_start_date = ? WHERE id = ?`, [start, mid]);
    let datesUpdated = 0;
    let datesSkipped = 0;
    const appliedDates = [];
    for (const d of dates) {
      const prev = await dbGet(
        `SELECT model_id AS modelId FROM utu_paket_meta WHERE production_date = ?`,
        [d]
      );
      const prevModelId =
        prev?.modelId != null && Number.isFinite(Number(prev.modelId)) ? Number(prev.modelId) : null;
      if (prevModelId != null && prevModelId !== mid) {
        datesSkipped += 1;
        continue;
      }
      const modelChanged = prevModelId !== mid;

      await dbRun(upsertSql, [d, packagingTarget, mid, name, model, d]);
      datesUpdated += 1;
      appliedDates.push(d);
      if (modelChanged || isTakipsanLinked) {
        await resetUtuPaketPackagingDay(d);
      } else if (!isTakipsanLinked) {
        await purgeUtuPaketTakipsanMetaOnly(d);
      }
    }
    if (!isTakipsanLinked) {
      await cleanupManualModelTakipsanArtifacts(mid);
    }
    await dbRun("COMMIT");
    return { ok: true, datesUpdated, datesCleared, datesSkipped, sessionStartDate: start, dates: appliedDates };
  } catch (e) {
    await dbRun("ROLLBACK").catch(() => {});
    throw e;
  }
}

/** Gün için atanmış ütü–paket modeli (ayarlardan); veri girişi modelinden bağımsız */
export async function getUtuPaketModelForDate(date) {
  const row = await dbGet(
    `SELECT m.model_id AS modelId, m.product_name AS productName, m.product_model AS productModel,
            pm.utu_paket_session_start_date AS utuPaketSessionStartDate
     FROM utu_paket_meta m
     LEFT JOIN product_models pm ON pm.id = m.model_id
     WHERE m.production_date = ? AND m.model_id IS NOT NULL`,
    [String(date)]
  );
  if (!row?.modelId) return null;
  return {
    modelId: Number(row.modelId),
    productName: String(row.productName || ""),
    productModel: String(row.productModel || ""),
    utuPaketSessionStartDate: row.utuPaketSessionStartDate
      ? String(row.utuPaketSessionStartDate)
      : null,
  };
}

export function listProductModels() {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT pm.id, pm.model_code AS modelCode, pm.product_name AS productName, pm.created_at AS createdAt,
              pm.takipsan_product_label AS takipsanProductLabel,
              pm.takipsan_order_code AS takipsanOrderCode,
              pm.target_quantity AS targetQuantity,
              pm.session_start_date AS sessionStartDate,
              pm.utu_paket_session_start_date AS utuPaketSessionStartDate,
              pm.primary_consignment_id AS primaryConsignmentId,
              pm.secondary_consignment_id AS secondaryConsignmentId,
              prod.firstDate AS productionFirstDate,
              prod.lastDate AS productionLastDate,
              COALESCE(prod.dayCount, 0) AS productionDayCount,
              up.firstDate AS utuPaketFirstDate,
              up.lastDate AS utuPaketLastDate,
              COALESCE(up.dayCount, 0) AS utuPaketDayCount
       FROM product_models pm
       LEFT JOIN (
         SELECT model_id,
                MIN(production_date) AS firstDate,
                MAX(production_date) AS lastDate,
                COUNT(*) AS dayCount
         FROM daily_product_meta
         WHERE model_id IS NOT NULL
         GROUP BY model_id
       ) prod ON prod.model_id = pm.id
       LEFT JOIN (
         SELECT model_id,
                MIN(production_date) AS firstDate,
                MAX(production_date) AS lastDate,
                COUNT(*) AS dayCount
         FROM utu_paket_meta
         WHERE model_id IS NOT NULL
         GROUP BY model_id
       ) up ON up.model_id = pm.id
       ORDER BY
         COALESCE(
           CASE
             WHEN prod.lastDate IS NOT NULL AND up.lastDate IS NOT NULL THEN MAX(prod.lastDate, up.lastDate)
             WHEN prod.lastDate IS NOT NULL THEN prod.lastDate
             WHEN up.lastDate IS NOT NULL THEN up.lastDate
             ELSE NULL
           END,
           pm.session_start_date,
           pm.created_at,
           '1970-01-01'
         ) DESC,
         pm.id DESC`,
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(
          (rows || []).map((r) => ({
            ...r,
            targetQuantity: Math.max(0, Math.floor(Number(r.targetQuantity) || 0)),
            productionDayCount: Math.max(0, Math.floor(Number(r.productionDayCount) || 0)),
            utuPaketDayCount: Math.max(0, Math.floor(Number(r.utuPaketDayCount) || 0)),
            isTakipsanLinked: isProductModelTakipsanLinked(r),
          }))
        );
      }
    );
  });
}

export function getProductModelWithBaselines(id) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT pm.id, pm.model_code AS modelCode, pm.product_name AS productName, pm.created_at AS createdAt,
              pm.takipsan_product_label AS takipsanProductLabel,
              pm.takipsan_order_code AS takipsanOrderCode,
              pm.target_quantity AS targetQuantity,
              pm.session_start_date AS sessionStartDate,
              pm.utu_paket_session_start_date AS utuPaketSessionStartDate,
              pm.primary_consignment_id AS primaryConsignmentId,
              pm.secondary_consignment_id AS secondaryConsignmentId,
              prod.firstDate AS productionFirstDate,
              prod.lastDate AS productionLastDate,
              COALESCE(prod.dayCount, 0) AS productionDayCount,
              up.firstDate AS utuPaketFirstDate,
              up.lastDate AS utuPaketLastDate,
              COALESCE(up.dayCount, 0) AS utuPaketDayCount
       FROM product_models pm
       LEFT JOIN (
         SELECT model_id,
                MIN(production_date) AS firstDate,
                MAX(production_date) AS lastDate,
                COUNT(*) AS dayCount
         FROM daily_product_meta
         WHERE model_id IS NOT NULL
         GROUP BY model_id
       ) prod ON prod.model_id = pm.id
       LEFT JOIN (
         SELECT model_id,
                MIN(production_date) AS firstDate,
                MAX(production_date) AS lastDate,
                COUNT(*) AS dayCount
         FROM utu_paket_meta
         WHERE model_id IS NOT NULL
         GROUP BY model_id
       ) up ON up.model_id = pm.id
       WHERE pm.id = ?`,
      [id],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve(null);
        db.all(
          `SELECT sort_order AS sortOrder, team_code AS teamCode, process_name AS processName,
                  COALESCE(arka_half, 0) AS arkaHalf
           FROM model_hedef_baselines WHERE model_id = ? ORDER BY sort_order ASC`,
          [id],
          (e2, baselines) => {
            if (e2) return reject(e2);
            db.all(
              `SELECT sort_order AS sortOrder, team_code AS teamCode, process_name AS processName,
                      COALESCE(arka_half, 0) AS arkaHalf
               FROM model_gunluk_ozet_processes WHERE model_id = ? ORDER BY sort_order ASC`,
              [id],
              (e3, dailySummaryProcesses) => {
                if (e3) return reject(e3);
                resolve({
                  ...row,
                  targetQuantity: Math.max(0, Math.floor(Number(row.targetQuantity) || 0)),
                  productionDayCount: Math.max(0, Math.floor(Number(row.productionDayCount) || 0)),
                  utuPaketDayCount: Math.max(0, Math.floor(Number(row.utuPaketDayCount) || 0)),
                  isTakipsanLinked: isProductModelTakipsanLinked(row),
                  baselines: baselines || [],
                  dailySummaryProcesses: dailySummaryProcesses || [],
                });
              }
            );
          }
        );
      }
    );
  });
}

const MAX_HEDEF_BASELINE_ROWS = 20;
const MAX_DAILY_SUMMARY_ROWS = 20;

function validateBaselineRows(teamCodes, baselines, { required = true } = {}) {
  const set = new Set(teamCodes);
  const rows = (Array.isArray(baselines) ? baselines : []).filter(
    (b) => String(b?.teamCode ?? "").trim() && String(b?.processName ?? "").trim()
  );
  if (required && rows.length === 0) {
    throw new Error("En az bir çalışılacak bölüm satırı gerekli");
  }
  if (rows.length > MAX_HEDEF_BASELINE_ROWS) {
    throw new Error(`En fazla ${MAX_HEDEF_BASELINE_ROWS} bölüm satırı eklenebilir`);
  }
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i];
    if (!set.has(String(b.teamCode))) {
      throw new Error(`Geçersiz bölüm kodu: ${b.teamCode}`);
    }
  }
  return rows;
}

function validateDailySummaryRows(teamCodes, rows) {
  const set = new Set(teamCodes);
  const list = Array.isArray(rows) ? rows : [];
  if (list.length > MAX_DAILY_SUMMARY_ROWS) {
    throw new Error(`En fazla ${MAX_DAILY_SUMMARY_ROWS} günlük özet prosesi eklenebilir`);
  }
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (!b || !String(b.teamCode ?? "").trim() || !String(b.processName ?? "").trim()) {
      throw new Error(`Günlük özet satır ${i + 1}: bölüm ve proses seçilmelidir`);
    }
    if (!set.has(String(b.teamCode))) {
      throw new Error(`Günlük özet: geçersiz bölüm kodu: ${b.teamCode}`);
    }
  }
}

async function insertDailySummaryRows(modelId, rows) {
  const list = Array.isArray(rows) ? rows : [];
  return new Promise((resolve, reject) => {
    db.run("DELETE FROM model_gunluk_ozet_processes WHERE model_id = ?", [modelId], (delErr) => {
      if (delErr) return reject(delErr);
      if (!list.length) return resolve();
      const stmt = db.prepare(
        `INSERT INTO model_gunluk_ozet_processes (model_id, sort_order, team_code, process_name, arka_half)
         VALUES (?, ?, ?, ?, ?)`
      );
      list.forEach((b, idx) => {
        const ah = Number(b.arkaHalf) === 1 ? 1 : 0;
        stmt.run([modelId, idx, String(b.teamCode).trim(), String(b.processName).trim(), ah]);
      });
      stmt.finalize((fe) => (fe ? reject(fe) : resolve()));
    });
  });
}

function isSqliteUniqueConstraint(err) {
  const msg = String(err?.message || err || "");
  return /UNIQUE constraint failed/i.test(msg);
}

function uniqueModelCodeError(code, existing) {
  const label = [existing?.productName, existing?.modelCode || code].filter(Boolean).join(" — ");
  return new Error(
    `Bu model kodu zaten kayıtlı${label ? ` (${label})` : ""}. Aynı kodla ikinci model eklenemez; listeden mevcut modeli düzenleyin veya ikinci sevkiyatı o modele bağlayın.`
  );
}

async function findProductModelByCode(code, excludeId = null) {
  const trimmed = String(code || "").trim();
  if (!trimmed) return null;
  if (excludeId != null && Number.isFinite(Number(excludeId))) {
    return dbGet(
      `SELECT id, model_code AS modelCode, product_name AS productName
       FROM product_models
       WHERE TRIM(LOWER(model_code)) = TRIM(LOWER(?)) AND id != ?
       LIMIT 1`,
      [trimmed, Number(excludeId)]
    );
  }
  return dbGet(
    `SELECT id, model_code AS modelCode, product_name AS productName
     FROM product_models
     WHERE TRIM(LOWER(model_code)) = TRIM(LOWER(?))
     LIMIT 1`,
    [trimmed]
  );
}

export async function refreshProductModelTargetsFromTakipsan(takipsan, modelId = null) {
  const qty = Math.max(0, Math.floor(Number(takipsan?.orderQuantity) || 0));
  const orderCode = String(takipsan?.orderCode || "").trim();
  const label = String(takipsan?.productLabel || "").trim();
  const productRef = String(takipsan?.productRef || label).trim();
  const parsed = splitTakipsanProductLabel(label);
  const explicitName = String(takipsan?.productName || "").trim();
  const explicitCode = String(takipsan?.modelCode || "").trim();
  const productName = explicitName || parsed.productName;
  const modelCode = explicitCode || parsed.modelCode || productRef;
  const productLabel = productRef || buildTakipsanProductLabel(productName, modelCode);

  if (modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0) {
    const codeConflict = modelCode ? await findProductModelByCode(modelCode, Number(modelId)) : null;
    const nextCode = codeConflict ? "" : modelCode;
    await dbRun(
      `UPDATE product_models SET
        target_quantity = ?,
        takipsan_product_label = CASE WHEN ? != '' THEN ? ELSE takipsan_product_label END,
        takipsan_order_code = CASE WHEN ? != '' THEN ? ELSE takipsan_order_code END,
        product_name = CASE WHEN ? != '' THEN ? ELSE product_name END,
        model_code = CASE WHEN ? != '' THEN ? ELSE model_code END
       WHERE id = ?`,
      [qty, productLabel, productLabel, orderCode, orderCode, productName, productName, nextCode, nextCode, Number(modelId)]
    );
    return { ok: true, targetQuantity: qty, productLabel, productName, modelCode };
  }

  await dbRun(
    `UPDATE product_models SET
      target_quantity = ?,
      takipsan_product_label = CASE WHEN ? != '' THEN ? ELSE takipsan_product_label END,
      takipsan_order_code = CASE WHEN ? != '' THEN ? ELSE takipsan_order_code END
     WHERE (? != '' AND takipsan_product_label = ?)
        OR (? != '' AND model_code = ?)
        OR (? != '' AND takipsan_order_code = ?)
        OR (? != '' AND ? != '' AND model_code = ? AND product_name = ?)`,
    [
      qty,
      productLabel,
      productLabel,
      orderCode,
      orderCode,
      productRef,
      productRef,
      modelCode,
      modelCode,
      orderCode,
      orderCode,
      modelCode,
      productName,
      modelCode,
      productName,
    ]
  );
  return { ok: true, targetQuantity: qty, productLabel, productName, modelCode };
}

export async function createProductModel(payload, teamCodes) {
  const tsl = String(payload?.takipsanProductLabel ?? "").trim();
  const toc = String(payload?.takipsanOrderCode ?? "").trim();
  const fromTakipsan = Boolean(payload?.fromTakipsan || tsl || toc);
  const parsed = splitTakipsanProductLabel(tsl);

  let code = String(payload?.modelCode ?? "").trim();
  let pname = String(payload?.productName ?? "").trim();
  if (fromTakipsan) {
    if (!code) code = parsed.modelCode || tsl;
    if (!pname) pname = parsed.productName;
    if (!code && tsl) code = tsl;
  }
  if (!code) throw new Error("Model kodu gerekli");

  const existingCode = await findProductModelByCode(code);
  if (existingCode) throw uniqueModelCodeError(code, existingCode);

  const tqty = Math.max(0, Math.floor(Number(payload?.targetQuantity) || 0));
  const sessionStart = payload?.sessionStartDate
    ? String(payload.sessionStartDate).trim()
    : null;
  const utuPaketSessionStart = payload?.utuPaketSessionStartDate
    ? String(payload.utuPaketSessionStartDate).trim()
    : null;
  const productLabel = fromTakipsan
    ? tsl || (pname && code ? buildTakipsanProductLabel(pname, code) : "")
    : "";
  const primaryConsignmentId = payload?.primaryConsignmentId
    ? String(payload.primaryConsignmentId).trim()
    : null;
  const secondaryConsignmentId = payload?.secondaryConsignmentId
    ? String(payload.secondaryConsignmentId).trim()
    : null;

  const requireBaselines = payload?.requireBaselines !== false;
  const rows = validateBaselineRows(teamCodes, payload?.baselines, { required: requireBaselines });
  validateDailySummaryRows(teamCodes, payload?.dailySummaryProcesses);
  const dailyRows = Array.isArray(payload?.dailySummaryProcesses) ? payload.dailySummaryProcesses : [];

  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO product_models (
        model_code, product_name, takipsan_product_label, takipsan_order_code, target_quantity, session_start_date,
        utu_paket_session_start_date, primary_consignment_id, secondary_consignment_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [code, pname, productLabel, toc, tqty, sessionStart, utuPaketSessionStart, primaryConsignmentId, secondaryConsignmentId],
      function onIns(err) {
        if (err) {
          if (isSqliteUniqueConstraint(err)) {
            return reject(uniqueModelCodeError(code, { modelCode: code, productName: pname }));
          }
          return reject(err);
        }
        const modelId = this.lastID;
        const stmt = db.prepare(
          `INSERT INTO model_hedef_baselines (model_id, sort_order, team_code, process_name, arka_half)
           VALUES (?, ?, ?, ?, ?)`
        );
        rows.forEach((b, idx) => {
          const ah = Number(b.arkaHalf) === 1 ? 1 : 0;
          stmt.run([modelId, idx, String(b.teamCode).trim(), String(b.processName).trim(), ah]);
        });
        stmt.finalize(async (fe) => {
          if (fe) return reject(fe);
          try {
            await insertDailySummaryRows(modelId, dailyRows);
            resolve({
              id: modelId,
              modelCode: code,
              productName: pname,
              targetQuantity: tqty,
              takipsanProductLabel: productLabel,
              takipsanOrderCode: toc,
              sessionStartDate: sessionStart,
              utuPaketSessionStartDate: utuPaketSessionStart,
              primaryConsignmentId,
              secondaryConsignmentId,
            });
          } catch (e) {
            reject(e);
          }
        });
      }
    );
  });
}

export async function updateProductModel(id, payload, teamCodes) {
  const existing = await getProductModelWithBaselines(id);
  if (!existing) throw new Error("Model bulunamadı");

  const sessionStart =
    payload?.sessionStartDate !== undefined
      ? payload.sessionStartDate
        ? String(payload.sessionStartDate).trim()
        : null
      : existing.sessionStartDate ?? null;

  const utuPaketSessionStart =
    payload?.utuPaketSessionStartDate !== undefined
      ? payload.utuPaketSessionStartDate
        ? String(payload.utuPaketSessionStartDate).trim()
        : null
      : existing.utuPaketSessionStartDate ?? null;

  const secondaryConsignmentId =
    payload?.secondaryConsignmentId !== undefined
      ? payload.secondaryConsignmentId
        ? String(payload.secondaryConsignmentId).trim()
        : null
      : existing.secondaryConsignmentId ?? null;

  const primaryConsignmentId =
    payload?.primaryConsignmentId !== undefined
      ? payload.primaryConsignmentId
        ? String(payload.primaryConsignmentId).trim()
        : null
      : existing.primaryConsignmentId ?? null;

  const isLinked = isProductModelTakipsanLinked({
    takipsanOrderCode: existing.takipsanOrderCode,
    takipsanProductLabel: existing.takipsanProductLabel,
    primaryConsignmentId,
    secondaryConsignmentId,
  });
  const code = isLinked ? String(existing.modelCode || "").trim() : String(payload?.modelCode ?? "").trim();
  const pname = isLinked
    ? String(existing.productName || "").trim()
    : String(payload?.productName ?? "").trim();
  if (!code) throw new Error("Model kodu gerekli");

  const existingCode = await findProductModelByCode(code, id);
  if (existingCode) throw uniqueModelCodeError(code, existingCode);

  const targetQuantity =
    payload?.targetQuantity !== undefined
      ? Math.max(0, Math.floor(Number(payload.targetQuantity) || 0))
      : Math.max(0, Math.floor(Number(existing.targetQuantity) || 0));

  const requireBaselines = payload?.requireBaselines !== false;
  const filledBaselines = validateBaselineRows(teamCodes, payload?.baselines, { required: requireBaselines });
  const rows =
    !requireBaselines && filledBaselines.length === 0
      ? (existing.baselines || []).map((b) => ({
          teamCode: b.teamCode,
          processName: b.processName,
          arkaHalf: b.arkaHalf ? 1 : 0,
        }))
      : filledBaselines;
  validateDailySummaryRows(teamCodes, payload?.dailySummaryProcesses);
  const dailyRows = Array.isArray(payload?.dailySummaryProcesses) ? payload.dailySummaryProcesses : [];

  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE product_models SET model_code = ?, product_name = ?, target_quantity = ?, session_start_date = ?, utu_paket_session_start_date = ?, primary_consignment_id = ?, secondary_consignment_id = ? WHERE id = ?`,
      [code, pname, targetQuantity, sessionStart, utuPaketSessionStart, primaryConsignmentId, secondaryConsignmentId, id],
      function onUp(err) {
        if (err) {
          if (isSqliteUniqueConstraint(err)) {
            return reject(uniqueModelCodeError(code, { modelCode: code, productName: pname }));
          }
          return reject(err);
        }
        if (this.changes === 0) return reject(new Error("Kayıt bulunamadı"));
        db.run("DELETE FROM model_hedef_baselines WHERE model_id = ?", [id], (delErr) => {
          if (delErr) return reject(delErr);
          const stmt = db.prepare(
            `INSERT INTO model_hedef_baselines (model_id, sort_order, team_code, process_name, arka_half)
             VALUES (?, ?, ?, ?, ?)`
          );
          rows.forEach((b, idx) => {
            const ah = Number(b.arkaHalf) === 1 ? 1 : 0;
            stmt.run([id, idx, String(b.teamCode).trim(), String(b.processName).trim(), ah]);
          });
          stmt.finalize(async (fe) => {
            if (fe) return reject(fe);
            try {
              await insertDailySummaryRows(id, dailyRows);
              await syncUtuPaketPackagingTargetForModel(id, targetQuantity, { isTakipsanLinked: isLinked });
              resolve({
                id,
                modelCode: code,
                productName: pname,
                targetQuantity,
                sessionStartDate: sessionStart,
                utuPaketSessionStartDate: utuPaketSessionStart,
                primaryConsignmentId,
                secondaryConsignmentId,
              });
            } catch (e) {
              reject(e);
            }
          });
        });
      }
    );
  });
}

export function getEkran5Target(id) {
  return new Promise((resolve, reject) => {
    db.get(
      "SELECT ekran5_target AS ekran5Target, target_quantity AS targetQuantity FROM product_models WHERE id = ?",
      [id],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve({ ekran5Target: null, targetQuantity: null });
        const v = row.ekran5Target;
        const tq = row.targetQuantity;
        resolve({
          ekran5Target: v != null && Number.isFinite(Number(v)) ? Number(v) : null,
          targetQuantity: tq != null && Number.isFinite(Number(tq)) && Number(tq) > 0 ? Number(tq) : null,
        });
      }
    );
  });
}

export function setEkran5Target(id, value) {
  const val = value != null && Number.isFinite(Number(value)) && Number(value) > 0
    ? Math.floor(Number(value))
    : null;
  return new Promise((resolve, reject) => {
    db.run(
      "UPDATE product_models SET ekran5_target = ? WHERE id = ?",
      [val, id],
      function onUp(err) {
        if (err) return reject(err);
        resolve({ id, ekran5Target: val });
      }
    );
  });
}

function parseBedenCekiTargets(raw) {
  const out = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
  if (raw == null || raw === "") return out;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object") {
      for (const code of UTU_PAKET_ALL_SIZE_CODES) {
        out[code] = Math.max(0, Math.floor(Number(parsed[code]) || 0));
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function getBedenCekiTargets(id) {
  return new Promise((resolve, reject) => {
    db.get(
      "SELECT beden_ceki_targets AS bedenCekiTargets FROM product_models WHERE id = ?",
      [id],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve({ targets: parseBedenCekiTargets(null) });
        resolve({ targets: parseBedenCekiTargets(row.bedenCekiTargets) });
      }
    );
  });
}

export function setBedenCekiTargets(id, targets) {
  const normalized = parseBedenCekiTargets(targets);
  const json = JSON.stringify(normalized);
  return new Promise((resolve, reject) => {
    db.run(
      "UPDATE product_models SET beden_ceki_targets = ? WHERE id = ?",
      [json, id],
      function onUp(err) {
        if (err) return reject(err);
        resolve({ id, targets: normalized });
      }
    );
  });
}

/** Model oturumundaki tüm 2XL beden kayıtlarını sil (TV Ekran5 dahil) */
export async function clearUtuPaket2xlBedenForModel(modelId) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) {
    throw new Error("Geçersiz model");
  }
  const sizeCode = UTU_PAKET_SIZE_CODE_2XL;
  const metaRows = await dbAll(`SELECT production_date FROM utu_paket_meta WHERE model_id = ?`, [mid]);
  for (const row of metaRows || []) {
    const d = String(row.production_date || "").trim();
    if (!d) continue;
    await dbRun(`DELETE FROM utu_paket_beden WHERE production_date = ? AND size_code = ?`, [d, sizeCode]);
    await dbRun(`DELETE FROM utu_paket_slot_beden WHERE production_date = ? AND size_code = ?`, [d, sizeCode]);
  }
  await dbRun(`DELETE FROM utu_paket_beden_b WHERE model_id = ? AND size_code = ?`, [mid, sizeCode]);
  return { ok: true, modelId: mid };
}

/** Ekran1 paylaşımlı manuel hedef — tüm kullanıcılar/TV aynı değeri görür */
export function getEkran1Target(id) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT ekran1_target AS ekran1Target, ekran5_target AS ekran5Target,
              target_quantity AS targetQuantity
       FROM product_models WHERE id = ?`,
      [id],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve({ ekran1Target: null, targetQuantity: null });
        const manual = row.ekran1Target ?? row.ekran5Target;
        const tq = row.targetQuantity;
        resolve({
          ekran1Target:
            manual != null && Number.isFinite(Number(manual)) && Number(manual) > 0
              ? Number(manual)
              : null,
          targetQuantity:
            tq != null && Number.isFinite(Number(tq)) && Number(tq) > 0 ? Number(tq) : null,
        });
      }
    );
  });
}

export function setEkran1Target(id, value) {
  const val =
    value != null && Number.isFinite(Number(value)) && Number(value) > 0
      ? Math.floor(Number(value))
      : null;
  return new Promise((resolve, reject) => {
    db.run(
      "UPDATE product_models SET ekran1_target = ? WHERE id = ?",
      [val, id],
      function onUp(err) {
        if (err) return reject(err);
        resolve({ id, ekran1Target: val });
      }
    );
  });
}

/** Silinmiş modele ait meta satırlarını temizler (ana ekranda hayalet ürün kalmasın). */
export async function purgeOrphanProductModelMeta() {
  await dbRun(`
    DELETE FROM daily_product_meta
    WHERE model_id IS NOT NULL
      AND model_id NOT IN (SELECT id FROM product_models)
  `);
  await dbRun(`
    DELETE FROM utu_paket_meta
    WHERE model_id IS NOT NULL
      AND model_id NOT IN (SELECT id FROM product_models)
  `);
  await dbRun(`
    UPDATE daily_product_meta SET secondary_model_id = NULL
    WHERE secondary_model_id IS NOT NULL
      AND secondary_model_id NOT IN (SELECT id FROM product_models)
  `);
  await dbRun(`
    UPDATE utu_paket_meta SET secondary_model_id = NULL
    WHERE secondary_model_id IS NOT NULL
      AND secondary_model_id NOT IN (SELECT id FROM product_models)
  `);
}

export async function deleteProductModel(id) {
  const mid = Number(id);
  if (!Number.isFinite(mid) || mid < 1) return { deleted: false };

  const exists = await dbGet(`SELECT id FROM product_models WHERE id = ?`, [mid]);
  if (!exists) return { deleted: false };

  await dbRun("BEGIN TRANSACTION");
  try {
    await dbRun(`UPDATE daily_product_meta SET secondary_model_id = NULL WHERE secondary_model_id = ?`, [mid]);
    await dbRun(`UPDATE utu_paket_meta SET secondary_model_id = NULL WHERE secondary_model_id = ?`, [mid]);
    await dbRun(`DELETE FROM daily_product_meta WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM utu_paket_meta WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM utu_paket_slots_b WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM utu_paket_beden_b WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM utu_paket_b_model_meta WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM production_entries_b WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM model_gunluk_ozet_processes WHERE model_id = ?`, [mid]);
    await dbRun(`DELETE FROM product_models WHERE id = ?`, [mid]);
    await dbRun("COMMIT");
    return { deleted: true };
  } catch (e) {
    await dbRun("ROLLBACK").catch(() => {});
    throw e;
  }
}

async function resolveWorkerIdsByName(workerId) {
  const id = Number(workerId);
  if (!Number.isFinite(id) || id < 1) return [];
  const row = await dbGet("SELECT name FROM workers WHERE id = ?", [id]);
  const nm = row?.name != null ? String(row.name).trim() : "";
  if (!nm) return [id];
  const idRows = await dbAll(
    "SELECT id FROM workers WHERE TRIM(LOWER(name)) = TRIM(LOWER(?))",
    [nm]
  );
  const ids = (idRows || []).map((r) => Number(r.id)).filter((n) => n > 0);
  return ids.length ? ids : [id];
}

const WORKER_COMP_SLOT_SQL = `
  COALESCE(SUM(p.t1000), 0) + COALESCE(SUM(p.h0900), 0) + COALESCE(SUM(p.h1000), 0) AS t1000,
  COALESCE(SUM(p.t1300), 0) + COALESCE(SUM(p.h1115), 0) + COALESCE(SUM(p.h1215), 0) + COALESCE(SUM(p.h1300), 0) AS t1300,
  COALESCE(SUM(p.t1600), 0) + COALESCE(SUM(p.h1445), 0) + COALESCE(SUM(p.h1545), 0) AS t1600,
  COALESCE(SUM(p.t1830), 0) + COALESCE(SUM(p.h1700), 0) + COALESCE(SUM(p.h1830), 0) AS t1830,
  COALESCE(SUM(${PRODUCTION_SUM_SQL}), 0) AS total,
  COUNT(DISTINCT p.production_date) AS activeDays
`;

const WORKER_COMP_ACTIVE_FILTER = `
  AND (w.created_at IS NULL OR w.created_at <= p.production_date)
  AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
`;

export async function getWorkerComparisonData({ worker1Id, worker2Id, startDate, endDate }) {
  const sd = String(startDate).trim();
  const ed = String(endDate).trim();
  const w1Ids = await resolveWorkerIdsByName(worker1Id);
  const w2Ids = await resolveWorkerIdsByName(worker2Id);
  const w1Set = new Set(w1Ids);
  const w2Set = new Set(w2Ids);

  const [w1Info, w2Info] = await Promise.all([
    dbGet("SELECT id, name, team, process FROM workers WHERE id = ?", [Number(worker1Id)]),
    dbGet("SELECT id, name, team, process FROM workers WHERE id = ?", [Number(worker2Id)]),
  ]);

  async function aggregateStats(ids) {
    if (!ids.length) {
      return { t1000: 0, t1300: 0, t1600: 0, t1830: 0, total: 0, activeDays: 0 };
    }
    const ph = ids.map(() => "?").join(",");
    const row = await dbGet(
      `
      SELECT ${WORKER_COMP_SLOT_SQL}
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.worker_id IN (${ph})
        AND p.production_date BETWEEN ? AND ?
        ${WORKER_COMP_ACTIVE_FILTER}
      `,
      [...ids, sd, ed]
    );
    const toNum = (v) => Number(v) || 0;
    return {
      t1000: toNum(row?.t1000),
      t1300: toNum(row?.t1300),
      t1600: toNum(row?.t1600),
      t1830: toNum(row?.t1830),
      total: toNum(row?.total),
      activeDays: toNum(row?.activeDays),
    };
  }

  const [s1, s2] = await Promise.all([aggregateStats(w1Ids), aggregateStats(w2Ids)]);

  const allIds = [...new Set([...w1Ids, ...w2Ids])];
  let dailyRows = [];
  if (allIds.length) {
    const ph = allIds.map(() => "?").join(",");
    dailyRows = await dbAll(
      `
      SELECT
        p.production_date AS date,
        p.worker_id AS workerId,
        (${PRODUCTION_SUM_SQL}) AS production
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.worker_id IN (${ph})
        AND p.production_date BETWEEN ? AND ?
        ${WORKER_COMP_ACTIVE_FILTER}
      ORDER BY p.production_date ASC
      `,
      [...allIds, sd, ed]
    );
  }

  const toNum = (v) => Number(v) || 0;
  const fmtWorker = (info, stats, primaryId) =>
    info
      ? {
          workerId: Number(primaryId),
          name: String(info.name || ""),
          team: String(info.team || ""),
          process: String(info.process || ""),
          t1000: stats.t1000,
          t1300: stats.t1300,
          t1600: stats.t1600,
          t1830: stats.t1830,
          total: stats.total,
          activeDays: stats.activeDays,
        }
      : null;

  const dateMap = new Map();
  for (const row of dailyRows || []) {
    const ds = String(row.date);
    if (!dateMap.has(ds)) dateMap.set(ds, { date: ds, w1: 0, w2: 0 });
    const entry = dateMap.get(ds);
    const wid = Number(row.workerId);
    const prod = toNum(row.production);
    if (w1Set.has(wid)) entry.w1 += prod;
    if (w2Set.has(wid)) entry.w2 += prod;
  }

  return {
    worker1: fmtWorker(w1Info, s1, worker1Id),
    worker2: fmtWorker(w2Info, s2, worker2Id),
    daily: [...dateMap.values()],
  };
}

/** Kişi bazlı analiz: her iş günü için dört saat dilimi + meta. `includeSameNameWorkers`: aynı ada sahip tüm worker kayıtları. */
export function getWorkerProductionDailyDetail({
  workerId,
  startDate,
  endDate,
  includeSameNameWorkers = false,
}) {
  return new Promise((resolve, reject) => {
    const mapRows = (rows) =>
      (rows || []).map((row) => {
        const z = (n) => Number(n) || 0;
        return {
          workerId: Number(row.workerId) || 0,
          productionDate: String(row.productionDate),
          name: String(row.name || ""),
          team: String(row.team || ""),
          process: String(row.process || ""),
          t1000: z(row.t1000),
          t1300: z(row.t1300),
          t1600: z(row.t1600),
          t1830: z(row.t1830),
          h0900: z(row.h0900),
          h1000: z(row.h1000),
          h1115: z(row.h1115),
          h1215: z(row.h1215),
          h1300: z(row.h1300),
          h1445: z(row.h1445),
          h1545: z(row.h1545),
          h1700: z(row.h1700),
          h1830: z(row.h1830),
          productName: String(row.productName || "").trim(),
          productModel: String(row.productModel || "").trim(),
          note: String(row.note || "").trim(),
        };
      });

    const runQuery = (ids) => {
      const uniq = [...new Set(ids.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
      if (uniq.length === 0) return resolve([]);
      const ph = uniq.map(() => "?").join(",");
      db.all(
        `
        SELECT
          p.worker_id AS workerId,
          p.production_date AS productionDate,
          w.name AS name,
          w.team AS team,
          w.process AS process,
          COALESCE(p.t1000, 0) AS t1000,
          COALESCE(p.t1300, 0) AS t1300,
          COALESCE(p.t1600, 0) AS t1600,
          COALESCE(p.t1830, 0) AS t1830,
          COALESCE(p.h0900, 0) AS h0900,
          COALESCE(p.h1000, 0) AS h1000,
          COALESCE(p.h1115, 0) AS h1115,
          COALESCE(p.h1215, 0) AS h1215,
          COALESCE(p.h1300, 0) AS h1300,
          COALESCE(p.h1445, 0) AS h1445,
          COALESCE(p.h1545, 0) AS h1545,
          COALESCE(p.h1700, 0) AS h1700,
          COALESCE(p.h1830, 0) AS h1830,
          COALESCE(m.product_name, '') AS productName,
          COALESCE(m.product_model, '') AS productModel,
          COALESCE(p.note, '') AS note
        FROM production_entries p
        JOIN workers w ON w.id = p.worker_id
        LEFT JOIN daily_product_meta m ON m.production_date = p.production_date
        WHERE p.worker_id IN (${ph})
          AND p.production_date BETWEEN ? AND ?
          AND (w.created_at IS NULL OR w.created_at <= p.production_date)
          AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
        ORDER BY p.production_date ASC, w.team ASC, w.process ASC, p.worker_id ASC
        `,
        [...uniq, startDate, endDate],
        (err, rows) => {
          if (err) return reject(err);
          resolve(mapRows(rows));
        }
      );
    };

    if (!includeSameNameWorkers) {
      return runQuery([workerId]);
    }

    db.get("SELECT name FROM workers WHERE id = ?", [workerId], (err, row) => {
      if (err) return reject(err);
      const nm = row?.name != null ? String(row.name) : "";
      if (!nm.trim()) return runQuery([workerId]);
      db.all(
        "SELECT id FROM workers WHERE TRIM(LOWER(name)) = TRIM(LOWER(?))",
        [nm],
        (err2, idRows) => {
          if (err2) return reject(err2);
          const ids = (idRows || []).map((r) => Number(r.id)).filter((n) => n > 0);
          runQuery(ids.length ? ids : [workerId]);
        }
      );
    });
  });
}

export function getWorkerHourlyBreakdown({ workerId, startDate, endDate }) {
  return new Promise((resolve, reject) => {
    db.get(
      `
      SELECT
        COALESCE(SUM(p.t1000), 0) AS t1000,
        COALESCE(SUM(p.t1300), 0) AS t1300,
        COALESCE(SUM(p.t1600), 0) AS t1600,
        COALESCE(SUM(p.t1830), 0) AS t1830,
        COALESCE(SUM(p.h0900), 0) AS h0900,
        COALESCE(SUM(p.h1000), 0) AS h1000,
        COALESCE(SUM(p.h1115), 0) AS h1115,
        COALESCE(SUM(p.h1215), 0) AS h1215,
        COALESCE(SUM(p.h1300), 0) AS h1300,
        COALESCE(SUM(p.h1445), 0) AS h1445,
        COALESCE(SUM(p.h1545), 0) AS h1545,
        COALESCE(SUM(p.h1700), 0) AS h1700,
        COALESCE(SUM(p.h1830), 0) AS h1830
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.worker_id = ?
        AND p.production_date BETWEEN ? AND ?
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      `,
      [workerId, startDate, endDate],
      (err, row) => {
        if (err) return reject(err);
        const z = (n) => Number(n) || 0;
        resolve({
          t1000: z(row?.t1000),
          t1300: z(row?.t1300),
          t1600: z(row?.t1600),
          t1830: z(row?.t1830),
          h0900: z(row?.h0900),
          h1000: z(row?.h1000),
          h1115: z(row?.h1115),
          h1215: z(row?.h1215),
          h1300: z(row?.h1300),
          h1445: z(row?.h1445),
          h1545: z(row?.h1545),
          h1700: z(row?.h1700),
          h1830: z(row?.h1830),
        });
      }
    );
  });
}

/** Tek gün: tüm çalışanların saatlik kolon toplamları (EKRAN4 toplu ortalama için). */
export function getWorkerHourlyBreakdownsForDate(productionDate) {
  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.id AS workerId,
        w.name,
        w.team,
        w.process,
        COALESCE(SUM(p.t1000), 0) AS t1000,
        COALESCE(SUM(p.t1300), 0) AS t1300,
        COALESCE(SUM(p.t1600), 0) AS t1600,
        COALESCE(SUM(p.t1830), 0) AS t1830,
        COALESCE(SUM(p.h0900), 0) AS h0900,
        COALESCE(SUM(p.h1000), 0) AS h1000,
        COALESCE(SUM(p.h1115), 0) AS h1115,
        COALESCE(SUM(p.h1215), 0) AS h1215,
        COALESCE(SUM(p.h1300), 0) AS h1300,
        COALESCE(SUM(p.h1445), 0) AS h1445,
        COALESCE(SUM(p.h1545), 0) AS h1545,
        COALESCE(SUM(p.h1700), 0) AS h1700,
        COALESCE(SUM(p.h1830), 0) AS h1830h
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.production_date = ?
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      GROUP BY w.id, w.name, w.team, w.process
      ORDER BY w.name ASC
      `,
      [String(productionDate)],
      (err, rows) => {
        if (err) return reject(err);
        const z = (n) => Number(n) || 0;
        resolve(
          (rows || []).map((row) => ({
            workerId: z(row.workerId),
            name: String(row.name || ""),
            team: String(row.team || ""),
            process: String(row.process || ""),
            t1000: z(row.t1000),
            t1300: z(row.t1300),
            t1600: z(row.t1600),
            t1830: z(row.t1830),
            h0900: z(row.h0900),
            h1000: z(row.h1000),
            h1115: z(row.h1115),
            h1215: z(row.h1215),
            h1300: z(row.h1300),
            h1445: z(row.h1445),
            h1545: z(row.h1545),
            h1700: z(row.h1700),
            h1830: z(row.h1830h)
          }))
        );
      }
    );
  });
}

export function getUsers() {
  return new Promise((resolve, reject) => {
    db.all(
      "SELECT id, username, role, created_at, IFNULL(permissions, '{}') AS permissions FROM users ORDER BY id DESC",
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
}

export function getUserById(userId) {
  return new Promise((resolve, reject) => {
    db.get(
      "SELECT id, username, role, IFNULL(permissions, '{}') AS permissions FROM users WHERE id = ? LIMIT 1",
      [userId],
      (err, row) => {
        if (err) return reject(err);
        resolve(row || null);
      }
    );
  });
}

export function createUser({ username, password }) {
  return new Promise((resolve, reject) => {
    const trimmed = String(username || "").trim();
    if (!trimmed) return reject(new Error("username zorunlu"));
    if (!password || String(password).length < 4) return reject(new Error("Sifre en az 4 karakter olmalı"));

    const salt = randomBytes(16).toString("hex");
    const password_hash = hashPassword(String(password), salt);

    db.run(
      "INSERT INTO users (username, password_hash, salt, role, permissions) VALUES (?, ?, ?, 'data_entry', ?)",
      [trimmed, password_hash, salt, DEFAULT_PERMS_JSON],
      function onInsert(err) {
        if (err) return reject(err);
        resolve({ id: this.lastID, username: trimmed, role: "data_entry" });
      }
    );
  });
}

export function deleteUser(userId) {
  return new Promise((resolve, reject) => {
    db.run("DELETE FROM users WHERE id = ? AND username <> 'admin'", [userId], function onDelete(err) {
      if (err) return reject(err);
      resolve({ deleted: this.changes > 0 });
    });
  });
}

export function updateUserPermissions({ userId, permissionsJson }) {
  return new Promise((resolve, reject) => {
    db.run(
      "UPDATE users SET permissions = ? WHERE id = ? AND role = 'data_entry'",
      [permissionsJson, userId],
      function onUpdate(err) {
        if (err) return reject(err);
        resolve({ updated: this.changes > 0 });
      }
    );
  });
}

export function resetUserPassword({ userId, password }) {
  return new Promise((resolve, reject) => {
    if (!password || String(password).length < 4) return reject(new Error("Sifre en az 4 karakter olmalı"));

    const salt = randomBytes(16).toString("hex");
    const password_hash = hashPassword(String(password), salt);

    db.run(
      "UPDATE users SET password_hash = ?, salt = ? WHERE id = ?",
      [password_hash, salt, userId],
      function onUpdate(err) {
        if (err) return reject(err);
        resolve({ updated: this.changes > 0 });
      }
    );
  });
}

export function verifyUserPassword({ username, password }) {
  return new Promise((resolve, reject) => {
    const trimmed = String(username || "").trim();
    if (!trimmed) return resolve(null);

    db.get(
      "SELECT id, username, role, password_hash, salt, IFNULL(permissions, '{}') AS permissions FROM users WHERE username = ? LIMIT 1",
      [trimmed],
      (err, row) => {
        if (err) return reject(err);
        if (!row) return resolve(null);

        const incomingHash = hashPassword(String(password), row.salt);
        const ok = constantTimeEqual(incomingHash, row.password_hash);
        if (!ok) return resolve(null);

        resolve({
          id: row.id,
          username: row.username,
          role: row.role,
          permissions: row.permissions,
        });
      }
    );
  });
}

export function getTeams() {
  return new Promise((resolve, reject) => {
    db.all("SELECT id, code, label, sort_order FROM teams", [], (err, rows) => {
      if (err) return reject(err);
      const sorted = (rows || []).slice().sort((a, b) =>
        String(a.label).localeCompare(String(b.label), "tr", { sensitivity: "base" })
      );
      resolve(sorted);
    });
  });
}

export function listTeamCodes() {
  return new Promise((resolve, reject) => {
    db.all("SELECT code FROM teams", [], (err, rows) => {
      if (err) return reject(err);
      resolve(rows.map((r) => r.code));
    });
  });
}

/** Bölüm adından teknik kod üretir (Türkçe harfler dönüştürülür). */
function slugifyTeamCodeFromLabel(label) {
  let s = String(label || "").normalize("NFC");
  const map = [
    ["ğ", "G"],
    ["Ğ", "G"],
    ["ü", "U"],
    ["Ü", "U"],
    ["ş", "S"],
    ["Ş", "S"],
    ["ı", "I"],
    ["İ", "I"],
    ["i", "I"],
    ["ö", "O"],
    ["Ö", "O"],
    ["ç", "C"],
    ["Ç", "C"],
  ];
  for (const [a, b] of map) s = s.split(a).join(b);
  s = s.toUpperCase();
  s = s.replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!s) s = "BOLUM";
  if (/^[0-9]/.test(s)) s = `B_${s}`;
  return s.slice(0, 48);
}

function normalizeTeamLabel(label) {
  return String(label || "")
    .trim()
    .toLocaleUpperCase("tr-TR");
}

export function addTeam({ label } = {}) {
  const lab = normalizeTeamLabel(label);
  if (!lab) return Promise.reject(new Error("Bölüm adı zorunlu"));
  return new Promise((resolve, reject) => {
    db.get("SELECT COALESCE(MAX(sort_order), 0) AS m FROM teams", [], (e0, row0) => {
      if (e0) return reject(e0);
      const so = (Number(row0?.m) || 0) + 10;
      const base = slugifyTeamCodeFromLabel(lab);
      let n = 0;
      const attempt = () => {
        const suffix = n === 0 ? "" : `_${n + 1}`;
        let code = `${base}${suffix}`.replace(/_+/g, "_").replace(/^_+|_+$/g, "");
        if (code.length > 64) code = code.slice(0, 64).replace(/_+$/g, "");
        if (!/^[A-Z]/.test(code)) code = `B_${code}`.slice(0, 64);
        db.run(
          "INSERT INTO teams (code, label, sort_order) VALUES (?, ?, ?)",
          [code, lab, so],
          function onRun(err) {
            if (err && String(err.message).includes("UNIQUE")) {
              n += 1;
              if (n > 200) return reject(new Error("Benzersiz kod üretilemedi"));
              return attempt();
            }
            if (err) return reject(err);
            resolve({ id: this.lastID, code, label: lab, sort_order: so });
          }
        );
      };
      attempt();
    });
  });
}

export function updateTeam(id, { label, sort_order }) {
  let lab = label !== undefined ? String(label).trim() : null;
  if (lab === "") return Promise.reject(new Error("Bölüm adı boş olamaz"));
  if (lab != null) lab = lab.toLocaleUpperCase("tr-TR");
  const so = sort_order !== undefined ? Number(sort_order) : null;
  if (sort_order !== undefined && !Number.isFinite(so)) {
    return Promise.reject(new Error("Geçersiz sıra numarası"));
  }
  return new Promise((resolve, reject) => {
    db.run(
      "UPDATE teams SET label = COALESCE(?, label), sort_order = COALESCE(?, sort_order) WHERE id = ?",
      [lab, so, id],
      function onRun(err) {
        if (err) return reject(err);
        resolve({ updated: this.changes > 0 });
      }
    );
  });
}

export function deleteTeam(id) {
  return new Promise((resolve, reject) => {
    db.get("SELECT code FROM teams WHERE id = ?", [id], (err, row) => {
      if (err) return reject(err);
      if (!row) return resolve({ deleted: false });
      const code = row.code;
      db.get(
        "SELECT 1 FROM workers WHERE team = ? LIMIT 1",
        [code],
        (err2, w) => {
          if (err2) return reject(err2);
          if (w) return reject(new Error("Bu bölümde kayıtlı çalışan varken silinemez"));
          db.run("DELETE FROM teams WHERE id = ?", [id], function onDel(err3) {
            if (err3) return reject(err3);
            resolve({ deleted: this.changes > 0 });
          });
        }
      );
    });
  });
}

export function getProcesses() {
  return new Promise((resolve, reject) => {
    db.all("SELECT id, name, sort_order FROM processes", [], (err, rows) => {
      if (err) return reject(err);
      const sorted = (rows || []).slice().sort((a, b) =>
        String(a.name).localeCompare(String(b.name), "tr", { sensitivity: "base" })
      );
      resolve(sorted);
    });
  });
}

export function listProcessNames() {
  return new Promise((resolve, reject) => {
    db.all("SELECT name FROM processes", [], (err, rows) => {
      if (err) return reject(err);
      const names = (rows || []).map((r) => r.name);
      names.sort((a, b) => String(a).localeCompare(String(b), "tr", { sensitivity: "base" }));
      resolve(names);
    });
  });
}

export function addProcess({ name } = {}) {
  const n = String(name || "").trim().toUpperCase();
  if (!n) return Promise.reject(new Error("Proses adı zorunlu"));
  return new Promise((resolve, reject) => {
    db.get("SELECT COALESCE(MAX(sort_order), 0) AS m FROM processes", [], (e0, row0) => {
      if (e0) return reject(e0);
      const so = (Number(row0?.m) || 0) + 10;
      db.run(
        "INSERT INTO processes (name, sort_order) VALUES (?, ?)",
        [n, so],
        function onRun(err) {
          if (err) {
            if (String(err.message).includes("UNIQUE")) return reject(new Error("Bu proses zaten kayıtlı"));
            return reject(err);
          }
          resolve({ id: this.lastID, name: n, sort_order: so });
        }
      );
    });
  });
}

export function updateProcess(id, { name, sort_order }) {
  const newName = name !== undefined ? String(name).trim().toUpperCase() : null;
  if (newName === "") return Promise.reject(new Error("Proses adı boş olamaz"));
  const so = sort_order !== undefined ? Number(sort_order) : null;
  if (sort_order !== undefined && !Number.isFinite(so)) {
    return Promise.reject(new Error("Geçersiz sıra numarası"));
  }
  return new Promise((resolve, reject) => {
    db.get("SELECT name FROM processes WHERE id = ?", [id], (err, oldRow) => {
      if (err) return reject(err);
      if (!oldRow) return resolve({ updated: false });
      const oldName = oldRow.name;
      const finalName = newName && newName.length > 0 ? newName : oldName;
      db.run(
        "UPDATE processes SET name = ?, sort_order = COALESCE(?, sort_order) WHERE id = ?",
        [finalName, so, id],
        function onRun(err2) {
          if (err2) {
            if (String(err2.message).includes("UNIQUE")) return reject(new Error("Bu proses adı zaten kullanılıyor"));
            return reject(err2);
          }
          if (finalName !== oldName) {
            db.run("UPDATE workers SET process = ? WHERE process = ?", [finalName, oldName], () => {});
          }
          resolve({ updated: this.changes > 0 });
        }
      );
    });
  });
}

export function deleteProcess(id) {
  return new Promise((resolve, reject) => {
    db.get("SELECT name FROM processes WHERE id = ?", [id], (err, row) => {
      if (err) return reject(err);
      if (!row) return resolve({ deleted: false });
      const n = row.name;
      db.get("SELECT 1 FROM workers WHERE process = ? LIMIT 1", [n], (err2, w) => {
        if (err2) return reject(err2);
        if (w) return reject(new Error("Bu prosesi kullanan çalışan varken silinemez"));
        db.run("DELETE FROM processes WHERE id = ?", [id], function onDel(err3) {
          if (err3) return reject(err3);
          resolve({ deleted: this.changes > 0 });
        });
      });
    });
  });
}

export function insertActivityLog({ actor_username, action, resource, details }) {
  const actor = String(actor_username || "sistem").slice(0, 200);
  const act = String(action || "olay").slice(0, 120);
  const res = resource == null ? "" : String(resource).slice(0, 200);
  const det = details == null ? "" : typeof details === "string" ? details : JSON.stringify(details);
  const detSafe = det.length > 8000 ? `${det.slice(0, 7997)}...` : det;
  const createdAt = utcNowSqlite();
  return new Promise((resolve, reject) => {
    db.run(
      "INSERT INTO activity_logs (created_at, actor_username, action, resource, details) VALUES (?, ?, ?, ?, ?)",
      [createdAt, actor, act, res, detSafe],
      function onRun(err) {
        if (err) return reject(err);
        resolve({ id: this.lastID });
      }
    );
  });
}

export function listActivityLogs(options = {}) {
  const {
    limit = 200,
    offset = 0,
    action: actionFilter,
    actor,
    resource,
    q,
    dateFrom,
    dateTo,
  } = options;

  const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const off = Math.max(Number(offset) || 0, 0);
  const conds = [];
  const params = [];

  if (actionFilter && String(actionFilter).trim()) {
    conds.push("action = ?");
    params.push(String(actionFilter).trim());
  }
  if (actor && String(actor).trim()) {
    conds.push("INSTR(LOWER(actor_username), LOWER(?)) > 0");
    params.push(String(actor).trim());
  }
  if (resource && String(resource).trim()) {
    conds.push("INSTR(LOWER(COALESCE(resource,'')), LOWER(?)) > 0");
    params.push(String(resource).trim());
  }
  if (q && String(q).trim()) {
    const s = String(q).trim();
    conds.push(
      "(INSTR(LOWER(COALESCE(details,'')), LOWER(?)) > 0 OR INSTR(LOWER(COALESCE(action,'')), LOWER(?)) > 0 OR INSTR(LOWER(COALESCE(resource,'')), LOWER(?)) > 0 OR INSTR(LOWER(COALESCE(actor_username,'')), LOWER(?)) > 0)"
    );
    params.push(s, s, s, s);
  }
  if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(String(dateFrom))) {
    conds.push("created_at >= ?");
    params.push(turkeyCalendarDayStartUtcSql(String(dateFrom)));
  }
  if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(String(dateTo))) {
    conds.push("created_at <= ?");
    params.push(turkeyCalendarDayEndUtcSql(String(dateTo)));
  }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const sql = `SELECT id, created_at, actor_username, action, resource, details
     FROM activity_logs
     ${where}
     ORDER BY id DESC
     LIMIT ? OFFSET ?`;
  params.push(lim, off);

  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

const PRODUCTION_SLOT_LOG_KEYS = [
  "h0900",
  "h1000",
  "h1115",
  "h1215",
  "h1300",
  "h1445",
  "h1545",
  "h1700",
  "h1830",
  "t1000",
  "t1300",
  "t1600",
  "t1830",
];

const UTU_PAKET_LOG_STAGE_KEYS = ["optik", "utu", "paketleme"];

/** Aktivite logu için yalnızca dolu saat dilimleri + toplam */
export function buildProductionSlotsLogFields(values) {
  const slots = {};
  let total = 0;
  for (const key of PRODUCTION_SLOT_LOG_KEYS) {
    const n = Math.max(0, Math.floor(Number(values?.[key]) || 0));
    if (n > 0) slots[key] = n;
    total += n;
  }
  return { slots, total };
}

/** Ütü–paket kayıt özeti (log detayı) */
export function buildUtuPaketLogSummaryFromPayload(body) {
  const stagesIn = body?.stages && typeof body.stages === "object" ? body.stages : {};
  const ekIn = body?.stageEkSayim && typeof body.stageEkSayim === "object" ? body.stageEkSayim : {};
  const ekOnceIn = body?.stageEkOnce && typeof body.stageEkOnce === "object" ? body.stageEkOnce : {};
  const bedenIn = body?.beden && typeof body.beden === "object" ? body.beden : {};
  const slotBedenIn =
    body?.paketlemeSlotBeden && typeof body.paketlemeSlotBeden === "object"
      ? body.paketlemeSlotBeden
      : null;
  const ekBedenIn =
    body?.paketlemeEkBeden && typeof body.paketlemeEkBeden === "object"
      ? body.paketlemeEkBeden
      : null;
  const stages = {};

  for (const stage of UTU_PAKET_LOG_STAGE_KEYS) {
    const raw = stagesIn[stage] && typeof stagesIn[stage] === "object" ? stagesIn[stage] : {};
    const slots = {};
    let slotSum = 0;
    for (const [key, value] of Object.entries(raw)) {
      const n = Math.max(0, Math.floor(Number(value) || 0));
      if (n > 0) {
        slots[key] = n;
        slotSum += n;
      }
    }
    const ek = Math.max(0, Math.floor(Number(ekIn[stage]) || 0));
    const ekOnce = Math.max(0, Math.floor(Number(ekOnceIn[stage]) || 0));
    if (slotSum > 0 || ek > 0 || ekOnce > 0) {
      stages[stage] = { slots, ek, ekOnce, total: slotSum + ek };
    }
  }

  const beden = {};
  for (const [code, value] of Object.entries(bedenIn)) {
    const n = Math.max(0, Math.floor(Number(value) || 0));
    if (n > 0) beden[String(code).trim()] = n;
  }

  const out = { stages };
  if (Object.keys(beden).length) out.beden = beden;
  if (slotBedenIn) {
    const paketlemeSlotBeden = {};
    for (const k of UTU_PAKET_SLOT_KEYS) {
      const row = slotBedenIn[k];
      if (!row || typeof row !== "object") continue;
      const sizes = {};
      for (const c of UTU_PAKET_ALL_SIZE_CODES) {
        const n = Math.max(0, Math.floor(Number(row[c]) || 0));
        if (n > 0) sizes[c] = n;
      }
      if (Object.keys(sizes).length) paketlemeSlotBeden[k] = sizes;
    }
    if (Object.keys(paketlemeSlotBeden).length) out.paketlemeSlotBeden = paketlemeSlotBeden;
  }
  if (ekBedenIn) {
    const paketlemeEkBeden = {};
    for (const c of UTU_PAKET_ALL_SIZE_CODES) {
      const n = Math.max(0, Math.floor(Number(ekBedenIn[c]) || 0));
      if (n > 0) paketlemeEkBeden[c] = n;
    }
    if (Object.keys(paketlemeEkBeden).length) out.paketlemeEkBeden = paketlemeEkBeden;
  }
  return out;
}

function parseActivityLogDetails(raw) {
  if (!raw?.trim()) return null;
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === "object" && !Array.isArray(o)) return o;
  } catch {
    /* düz metin */
  }
  return null;
}

function productionLogNeedsEnrichment(details) {
  if (!details || typeof details !== "object") return false;
  if (!details.workerId || !details.date) return false;
  if (!details.slots || typeof details.slots !== "object") return true;
  return Object.keys(details.slots).length === 0 && !details.total;
}

function utuPaketLogNeedsEnrichment(details) {
  if (!details || typeof details !== "object") return false;
  if (!details.date) return false;
  if (!details.stages || typeof details.stages !== "object") return true;
  return Object.keys(details.stages).length === 0;
}

/** Eski log satırlarına üretim / ütü–paket sayılarını DB'den ekler (gösterim için) */
export async function enrichActivityLogRows(rows) {
  if (!rows?.length) return rows || [];

  const parsed = rows.map((row) => ({ row, details: parseActivityLogDetails(row.details) }));
  const prodKeys = new Map();
  const utuDates = new Set();

  for (const { row, details } of parsed) {
    if (row.action === "uretim_kayit" && productionLogNeedsEnrichment(details)) {
      const workerId = Number(details.workerId);
      const date = String(details.date).trim();
      if (Number.isFinite(workerId) && workerId > 0 && date) {
        prodKeys.set(`${workerId}|${date}`, { workerId, date });
      }
    }
    if (row.action === "utu_paket_kaydet" && utuPaketLogNeedsEnrichment(details)) {
      const date = String(details.date).trim();
      if (date) utuDates.add(date);
    }
  }

  const prodCache = new Map();
  for (const { workerId, date } of prodKeys.values()) {
    const entry = await getProductionEntrySlots(workerId, date);
    if (entry) {
      prodCache.set(`${workerId}|${date}`, buildProductionSlotsLogFields(entry));
    }
  }

  const utuCache = new Map();
  for (const date of utuDates) {
    try {
      const day = await getUtuPaketDay(date);
      const summary = buildUtuPaketLogSummaryFromPayload(day);
      if (Object.keys(summary.stages || {}).length || summary.beden) {
        utuCache.set(date, summary);
      }
    } catch {
      /* gün yok */
    }
  }

  return parsed.map(({ row, details }) => {
    if (!details) return row;

    let next = details;
    if (row.action === "uretim_kayit" && productionLogNeedsEnrichment(details)) {
      const workerId = Number(details.workerId);
      const date = String(details.date).trim();
      const hit = prodCache.get(`${workerId}|${date}`);
      if (hit) next = { ...details, slots: hit.slots, total: hit.total };
    }
    if (row.action === "utu_paket_kaydet" && utuPaketLogNeedsEnrichment(details)) {
      const date = String(details.date).trim();
      const hit = utuCache.get(date);
      if (hit) {
        next = { ...details, stages: hit.stages };
        if (hit.beden) next.beden = hit.beden;
      }
    }

    if (next === details) return row;
    return { ...row, details: JSON.stringify(next) };
  });
}

// ─── Tamir Oranı ─────────────────────────────────────────────────────────────

export function getRepairEntries(date) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT process_name, repair_count FROM repair_entries
       WHERE repair_date = ? ORDER BY repair_count DESC`,
      [date],
      (err, rows) => {
        if (err) return reject(err);
        resolve((rows || []).map((r) => ({ processName: r.process_name, repairCount: r.repair_count })));
      }
    );
  });
}

export function upsertRepairEntries(date, entries) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run("BEGIN", (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(`DELETE FROM repair_entries WHERE repair_date = ?`, [date], (delErr) => {
          if (delErr) {
            db.run("ROLLBACK");
            return reject(delErr);
          }
          const filtered = (entries || []).filter((e) => e.repairCount > 0);
          if (filtered.length === 0) {
            db.run("COMMIT", (commitErr) => {
              if (commitErr) return reject(commitErr);
              resolve({ ok: true });
            });
            return;
          }
          const stmt = db.prepare(
            `INSERT INTO repair_entries (repair_date, process_name, repair_count) VALUES (?, ?, ?)
             ON CONFLICT(repair_date, process_name) DO UPDATE SET repair_count = excluded.repair_count`
          );
          for (const e of filtered) {
            stmt.run([date, String(e.processName).trim(), Number(e.repairCount)]);
          }
          stmt.finalize((finalErr) => {
            if (finalErr) {
              db.run("ROLLBACK");
              return reject(finalErr);
            }
            db.run("COMMIT", (commitErr) => {
              if (commitErr) return reject(commitErr);
              resolve({ ok: true });
            });
          });
        });
      });
    });
  });
}

export function deleteRepairEntries(date) {
  return new Promise((resolve, reject) => {
    db.run(`DELETE FROM repair_entries WHERE repair_date = ?`, [date], function (err) {
      if (err) return reject(err);
      resolve({ deleted: this.changes });
    });
  });
}

export async function getRepairHistory(startDate, endDate) {
  // 1. Tamir kayıtlarını çek (tarih + toplam tamir adedi)
  const repairRows = await new Promise((resolve, reject) => {
    db.all(
      `SELECT repair_date, SUM(repair_count) AS total_repairs
       FROM repair_entries
       WHERE repair_date BETWEEN ? AND ?
       GROUP BY repair_date
       ORDER BY repair_date DESC`,
      [startDate, endDate],
      (err, rows) => { if (err) return reject(err); resolve(rows || []); }
    );
  });

  if (repairRows.length === 0) return [];

  // 2. Her günün genel tamamlananını hedef aşama formülüyle hesapla
  const results = [];
  for (const row of repairRows) {
    const date = row.repair_date;
    let genelTamamlanan = 0;
    try {
      // Günün modelini al
      const metaRow = await dbGet(
        `SELECT model_id FROM daily_product_meta WHERE production_date = ?`,
        [date]
      );
      const modelId = metaRow?.model_id ?? null;
      const stageTotals = await getHedefTakipStageTotals(date, date, modelId);
      const stages = stageTotals.stages ?? [];
      if (stages.length > 0) {
        const nums = stages.map((s) => (typeof s.total === "number" && s.total > 0 ? s.total : null)).filter((n) => n !== null);
        genelTamamlanan = nums.length > 0 ? Math.min(...nums) : 0;
      }
    } catch {
      genelTamamlanan = 0;
    }
    const totalRepairs = Number(row.total_repairs) || 0;
    const repairRate = genelTamamlanan > 0
      ? Math.round((totalRepairs / genelTamamlanan) * 10000) / 100
      : 0;
    results.push({
      repairDate: date,
      totalRepairs,
      totalProduction: Math.round(genelTamamlanan),
      repairRate,
    });
  }
  return results;
}

/* ═══════════════════════════════════════════════════════════
   İş Hesaplama — model günlerine göre personel verim özeti
═══════════════════════════════════════════════════════════ */

/**
 * Günlük meta `model_id` seçilen modele eşit olan tarihlerde, aynı modelin dk tablosunda
 * tanımlı bölüm+proses istasyonundaki personelin günlük verimlilik ortalaması.
 * Günlük hedef: dk × 60 × 9 (ana uygulama ile aynı).
 */
export async function getJobCalcModelWorkerStats(modelId, modelCode, startDate, endDate) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) {
    throw new Error("Geçersiz modelId");
  }
  const code = String(modelCode ?? "").trim();
  if (!code) throw new Error("modelCode gerekli");
  const sd = String(startDate ?? "").trim();
  const ed = String(endDate ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sd) || !/^\d{4}-\d{2}-\d{2}$/.test(ed)) {
    throw new Error("Geçersiz tarih aralığı");
  }

  const line = HEDEF_PRODUCTION_LINE_SQL;
  const rows = await dbAll(
    `
    SELECT
      w.id AS workerId,
      w.name AS name,
      w.team AS team,
      w.process AS process,
      p.production_date AS productionDate,
      (${line}) AS dayTotal,
      CAST(TRIM(COALESCE(pv.dk_adet, '0')) AS REAL) AS dkAdet
    FROM production_entries p
    JOIN workers w ON w.id = p.worker_id
    INNER JOIN daily_product_meta m ON m.production_date = p.production_date AND m.model_id = ?
    INNER JOIN proses_veri_rows pv ON pv.model_code = ?
      AND pv.team_code = w.team
      AND TRIM(COALESCE(pv.process_name, '')) = TRIM(COALESCE(w.process, ''))
    WHERE p.production_date BETWEEN ? AND ?
      AND (w.created_at IS NULL OR date(w.created_at) <= p.production_date)
      AND (w.deleted_at IS NULL OR date(w.deleted_at) > p.production_date)
      AND NOT EXISTS (
        SELECT 1 FROM worker_roster_day_hide h
        WHERE h.worker_id = w.id AND h.hide_date = p.production_date
      )
      AND CAST(TRIM(COALESCE(pv.dk_adet, '0')) AS REAL) > 0
    `,
    [mid, code, sd, ed]
  );

  const byWorker = new Map();
  for (const r of rows || []) {
    const wid = Number(r.workerId);
    const dk = Number(r.dkAdet) || 0;
    const dayTotal = Number(r.dayTotal) || 0;
    const gunluk = dk * 60 * 9;
    let eff = null;
    if (gunluk > 0 && dayTotal > 0) {
      eff = Math.min(100, Math.round((dayTotal / gunluk) * 100));
    }
    if (!byWorker.has(wid)) {
      byWorker.set(wid, {
        workerId: wid,
        name: r.name,
        team: r.team,
        process: r.process,
        dkAdet: dk,
        effs: [],
        rosterDates: new Set(),
      });
    }
    const o = byWorker.get(wid);
    if (r.productionDate) o.rosterDates.add(String(r.productionDate));
    if (eff !== null) o.effs.push(eff);
  }

  const workers = [];
  for (const o of byWorker.values()) {
    const n = o.effs.length;
    const avgEff = n > 0 ? Math.round(o.effs.reduce((a, b) => a + b, 0) / n) : null;
    const nominal = o.dkAdet * 60;
    const nominalR = Math.round(nominal * 100) / 100;
    const avgEffective =
      avgEff != null ? Math.round(((nominal * avgEff) / 100) * 100) / 100 : null;
    workers.push({
      workerId: o.workerId,
      name: o.name,
      team: o.team,
      process: o.process,
      nominalPerHour: nominalR,
      avgEfficiencyPercent: avgEff,
      modelRosterDays: o.rosterDates.size,
      effSampleDays: n,
      avgEffectivePerHour: avgEffective,
    });
  }

  workers.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "tr"));

  const withEff = workers.filter((w) => w.avgEfficiencyPercent != null);
  const overallAvgEfficiencyPercent =
    withEff.length === 0
      ? null
      : Math.round(withEff.reduce((s, w) => s + w.avgEfficiencyPercent, 0) / withEff.length);

  /** Gün bazında hedef takip «genel tamamlanan» (aşama minimumu), sadece bu model günlük meta ile işaretli günler — toplam adet */
  const metaDays = await dbAll(
    `
    SELECT production_date AS d
    FROM daily_product_meta
    WHERE model_id = ? AND production_date BETWEEN ? AND ?
    ORDER BY production_date
    `,
    [mid, sd, ed]
  );
  let completedGenelTotal = 0;
  for (const md of metaDays || []) {
    const d = md.d;
    if (!d) continue;
    try {
      const stageTotals = await getHedefTakipStageTotals(String(d), String(d), mid);
      const stages = stageTotals.stages ?? [];
      const nums = stages
        .map((s) => (typeof s.total === "number" && s.total > 0 ? s.total : null))
        .filter((n) => n !== null);
      const genel = nums.length > 0 ? Math.min(...nums) : 0;
      completedGenelTotal += Math.round(Number(genel)) || 0;
    } catch {
      /* gün atlanır */
    }
  }
  const modelMetaDayCount = (metaDays || []).length;
  const modelWorkDates = (metaDays || [])
    .map((md) => String(md.d || "").trim())
    .filter(Boolean)
    .sort();

  return {
    startDate: sd,
    endDate: ed,
    modelId: mid,
    modelCode: code,
    workers,
    overallAvgEfficiencyPercent,
    completedGenelTotal,
    modelMetaDayCount,
    modelWorkDates,
  };
}

/**
 * Model Analizi: seçilen model günlük meta ile işaretli iş günlerinde genel tamamlanan,
 * günlük proses bazlı üretim toplamları ve dönem özeti.
 */
export async function getModelAnalysisReport(modelId, modelCode, startDate, endDate) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) {
    throw new Error("Geçersiz modelId");
  }
  const code = String(modelCode ?? "").trim();
  if (!code) throw new Error("modelCode gerekli");
  const sd = String(startDate ?? "").trim();
  const ed = String(endDate ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sd) || !/^\d{4}-\d{2}-\d{2}$/.test(ed)) {
    throw new Error("Geçersiz tarih aralığı");
  }

  const pm = await dbGet(
    `SELECT model_code AS modelCode, product_name AS productName FROM product_models WHERE id = ? LIMIT 1`,
    [mid]
  );
  if (!pm) throw new Error("Model bulunamadı");
  if (String(pm.modelCode || "").trim() !== code) {
    throw new Error("modelCode modelId ile eşleşmiyor");
  }

  const metaDays = await dbAll(
    `
    SELECT production_date AS d
    FROM daily_product_meta
    WHERE model_id = ? AND production_date BETWEEN ? AND ?
    ORDER BY production_date
    `,
    [mid, sd, ed]
  );

  const line = HEDEF_PRODUCTION_LINE_SQL;
  const prodRows = await dbAll(
    `
    SELECT
      p.production_date AS d,
      w.team AS team,
      TRIM(COALESCE(w.process, '')) AS processName,
      SUM((${line})) AS adet
    FROM production_entries p
    JOIN workers w ON w.id = p.worker_id
    INNER JOIN daily_product_meta m ON m.production_date = p.production_date AND m.model_id = ?
    WHERE p.production_date BETWEEN ? AND ?
      AND (w.created_at IS NULL OR date(w.created_at) <= p.production_date)
      AND (w.deleted_at IS NULL OR date(w.deleted_at) > p.production_date)
      AND NOT EXISTS (
        SELECT 1 FROM worker_roster_day_hide h
        WHERE h.worker_id = w.id AND h.hide_date = p.production_date
      )
    GROUP BY p.production_date, w.team, TRIM(COALESCE(w.process, ''))
    `,
    [mid, sd, ed]
  );

  const byDate = new Map();
  const procAgg = new Map();
  for (const r of prodRows || []) {
    const d = r.d;
    const team = String(r.team || "");
    const proc = String(r.processName || "");
    const adet = Math.round(Number(r.adet)) || 0;
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push({ teamCode: team, processName: proc, adet });

    const pk = `${team}\t${proc}`;
    if (!procAgg.has(pk)) {
      procAgg.set(pk, { teamCode: team, processName: proc, adet: 0, dates: new Set() });
    }
    const o = procAgg.get(pk);
    o.adet += adet;
    if (adet > 0) o.dates.add(d);
  }

  const days = [];
  let completedGenelTotal = 0;
  let totalProsesAdetAllDays = 0;

  for (const md of metaDays || []) {
    const d = md.d;
    if (!d) continue;
    let genelTamamlanan = 0;
    try {
      const stageTotals = await getHedefTakipStageTotals(String(d), String(d), mid);
      const stages = stageTotals.stages ?? [];
      const nums = stages
        .map((s) => (typeof s.total === "number" && s.total > 0 ? s.total : null))
        .filter((n) => n !== null);
      genelTamamlanan = nums.length > 0 ? Math.round(Math.min(...nums)) : 0;
    } catch {
      genelTamamlanan = 0;
    }
    const lines = (byDate.get(d) || []).slice().sort((a, b) => {
      const tc = a.teamCode.localeCompare(b.teamCode, "tr");
      if (tc !== 0) return tc;
      return a.processName.localeCompare(b.processName, "tr");
    });
    const totalProsesAdet = lines.reduce((s, x) => s + x.adet, 0);
    completedGenelTotal += genelTamamlanan;
    totalProsesAdetAllDays += totalProsesAdet;
    days.push({
      date: d,
      genelTamamlanan,
      lines,
      totalProsesAdet,
    });
  }

  const processTotals = [...procAgg.values()]
    .map((o) => ({
      teamCode: o.teamCode,
      processName: o.processName,
      adet: Math.round(o.adet),
      activeDays: o.dates.size,
    }))
    .sort(
      (a, b) =>
        b.adet - a.adet ||
        a.teamCode.localeCompare(b.teamCode, "tr") ||
        a.processName.localeCompare(b.processName, "tr")
    );

  return {
    modelId: mid,
    modelCode: code,
    productName: pm.productName ? String(pm.productName) : null,
    startDate: sd,
    endDate: ed,
    workDayCount: (metaDays || []).length,
    completedGenelTotal,
    totalProsesAdetAllDays,
    days,
    processTotals,
  };
}

/* ═══════════════════════════════════════════════════════════
   Proses Veri Rows  (sunucu tarafı kalıcı depolama)
═══════════════════════════════════════════════════════════ */

/**
 * Belirtilen model kodu için kayıtlı proses veri satırlarını döner.
 * @param {string} modelCode
 * @returns {Promise<Array<{teamCode,teamLabel,processName,dkAdet}>>}
 */
export function getProsesVeriRows(modelCode) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT team_code, team_label, process_name, dk_adet
         FROM proses_veri_rows
        WHERE model_code = ?
        ORDER BY sort_order, id`,
      [modelCode],
      (err, rows) => {
        if (err) return reject(err);
        resolve(
          (rows || []).map((r, i) => ({
            id: i + 1,
            teamCode: r.team_code,
            teamLabel: r.team_label,
            processName: r.process_name,
            dkAdet: r.dk_adet,
          }))
        );
      }
    );
  });
}

/**
 * Belirtilen model kodu için tüm satırları kaydeder (tam değiştir).
 * @param {string} modelCode
 * @param {Array<{teamCode,teamLabel,processName,dkAdet}>} rows
 * @returns {Promise<void>}
 */
export function saveProsesVeriRows(modelCode, rows) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run("BEGIN TRANSACTION");
      db.run(
        "DELETE FROM proses_veri_rows WHERE model_code = ?",
        [modelCode],
        (delErr) => {
          if (delErr) {
            db.run("ROLLBACK");
            return reject(delErr);
          }
          if (!rows || rows.length === 0) {
            db.run("COMMIT", (commitErr) => {
              if (commitErr) return reject(commitErr);
              resolve();
            });
            return;
          }
          const stmt = db.prepare(
            `INSERT INTO proses_veri_rows
               (model_code, team_code, team_label, process_name, dk_adet, sort_order)
             VALUES (?, ?, ?, ?, ?, ?)`
          );
          let insertErr = null;
          rows.forEach((row, idx) => {
            stmt.run(
              [modelCode, row.teamCode ?? "", row.teamLabel ?? "", row.processName ?? "", row.dkAdet ?? "0", idx],
              (e) => { if (e && !insertErr) insertErr = e; }
            );
          });
          stmt.finalize((finalErr) => {
            if (insertErr || finalErr) {
              db.run("ROLLBACK");
              return reject(insertErr || finalErr);
            }
            db.run("COMMIT", (commitErr) => {
              if (commitErr) return reject(commitErr);
              resolve();
            });
          });
        }
      );
    });
  });
}

function normBirthdayPart(s) {
  return String(s ?? "")
    .trim()
    .toLocaleUpperCase("tr-TR");
}

function turkeyTodayMmDd() {
  const iso = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" });
  return iso.slice(5, 10);
}

export function listPersonnelBirthdays() {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT id, first_name AS firstName, last_name AS lastName, birth_date AS birthDate
       FROM personnel_birthdays
       ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE`,
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      }
    );
  });
}

export function listPersonnelBirthdaysToday() {
  const mmdd = turkeyTodayMmDd();
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT id, first_name AS firstName, last_name AS lastName, birth_date AS birthDate
       FROM personnel_birthdays
       WHERE substr(birth_date, 6, 5) = ?`,
      [mmdd],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      }
    );
  });
}

export function addPersonnelBirthday({ firstName, lastName, birthDate }) {
  const fn = normBirthdayPart(firstName);
  const ln = normBirthdayPart(lastName);
  const bd = String(birthDate || "").trim();
  if (!fn || !ln || !/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
    return Promise.reject(new Error("Geçersiz ad, soyad veya doğum tarihi (YYYY-MM-DD)"));
  }
  return new Promise((resolve, reject) => {
    db.get(
      "SELECT id, birth_date FROM personnel_birthdays WHERE first_name = ? AND last_name = ?",
      [fn, ln],
      (e0, row) => {
        if (e0) return reject(e0);
        if (row) {
          if (row.birth_date === bd) {
            const err = new Error("Bu isim ve doğum tarihi zaten kayıtlı.");
            err.code = "DUPLICATE_SAME";
            return reject(err);
          }
          db.run(
            "UPDATE personnel_birthdays SET birth_date = ? WHERE id = ?",
            [bd, row.id],
            function (uErr) {
              if (uErr) return reject(uErr);
              resolve({ id: row.id, firstName: fn, lastName: ln, birthDate: bd, updated: true });
            }
          );
          return;
        }
        db.run(
          `INSERT INTO personnel_birthdays (first_name, last_name, birth_date) VALUES (?, ?, ?)`,
          [fn, ln, bd],
          function (err) {
            if (err) return reject(err);
            resolve({ id: this.lastID, firstName: fn, lastName: ln, birthDate: bd });
          }
        );
      }
    );
  });
}

export function updatePersonnelBirthday(id, { firstName, lastName, birthDate }) {
  const fn = normBirthdayPart(firstName);
  const ln = normBirthdayPart(lastName);
  const bd = String(birthDate || "").trim();
  if (!fn || !ln || !/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
    return Promise.reject(new Error("Geçersiz ad, soyad veya doğum tarihi (YYYY-MM-DD)"));
  }
  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE personnel_birthdays SET first_name = ?, last_name = ?, birth_date = ? WHERE id = ?`,
      [fn, ln, bd, id],
      function (err) {
        if (err) return reject(err);
        resolve({ updated: this.changes > 0 });
      }
    );
  });
}

export function deletePersonnelBirthday(id) {
  return new Promise((resolve, reject) => {
    db.run(`DELETE FROM personnel_birthdays WHERE id = ?`, [id], function (err) {
      if (err) return reject(err);
      resolve({ deleted: this.changes > 0 });
    });
  });
}

/**
 * Toplu Excel: replaceAll=true ise önce tüm kayıtlar silinir, sonra dosyadaki liste yüklenir.
 * replaceAll=false: aynı (ad, soyad) tek kayıt; aynı tarih tekrarı → duplicateSame.
 */
export function bulkInsertPersonnelBirthdays(rows, { replaceAll = false } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  return new Promise((resolve, reject) => {
    if (list.length === 0 && !replaceAll) {
      resolve({ inserted: 0, skippedInvalid: 0, duplicateSame: 0, updated: 0, deleted: 0 });
      return;
    }
    let inserted = 0;
    let skippedInvalid = 0;
    let duplicateSame = 0;
    let updated = 0;
    let deleted = 0;

    db.run("BEGIN", (bErr) => {
      if (bErr) return reject(bErr);

      const fail = (e) => {
        db.run("ROLLBACK", () => reject(e));
      };

      const step = (i) => {
        if (i >= list.length) {
          db.run("COMMIT", (cErr) => {
            if (cErr) return reject(cErr);
            resolve({ inserted, skippedInvalid, duplicateSame, updated, deleted });
          });
          return;
        }
        const r = list[i];
        const fn = normBirthdayPart(r?.firstName);
        const ln = normBirthdayPart(r?.lastName);
        const bd = String(r?.birthDate || "").trim();
        if (!fn || !ln || !/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
          skippedInvalid++;
          step(i + 1);
          return;
        }
        if (replaceAll) {
          db.run(
            "INSERT INTO personnel_birthdays (first_name, last_name, birth_date) VALUES (?, ?, ?)",
            [fn, ln, bd],
            function (insErr) {
              if (insErr) return fail(insErr);
              inserted++;
              step(i + 1);
            }
          );
          return;
        }
        db.get(
          "SELECT id, birth_date FROM personnel_birthdays WHERE first_name = ? AND last_name = ?",
          [fn, ln],
          (e, row) => {
            if (e) return fail(e);
            if (!row) {
              db.run(
                "INSERT INTO personnel_birthdays (first_name, last_name, birth_date) VALUES (?, ?, ?)",
                [fn, ln, bd],
                function (insErr) {
                  if (insErr) return fail(insErr);
                  inserted++;
                  step(i + 1);
                }
              );
              return;
            }
            if (row.birth_date === bd) {
              duplicateSame++;
              step(i + 1);
              return;
            }
            db.run(
              "UPDATE personnel_birthdays SET birth_date = ? WHERE id = ?",
              [bd, row.id],
              function (uErr) {
                if (uErr) return fail(uErr);
                updated++;
                step(i + 1);
              }
            );
          }
        );
      };

      const startInsert = () => step(0);

      if (replaceAll) {
        db.run("DELETE FROM personnel_birthdays", function (delErr) {
          if (delErr) return fail(delErr);
          deleted = this.changes;
          startInsert();
        });
        return;
      }

      startInsert();
    });
  });
}

/** Genel Verimlilik sayfasındaki dk hedefleriyle aynı model kod (sunucu tarafında rapor uyumu) */
export const GENEL_VERIMLILIK_MODEL_CODE_SERVER = "__genel_verimlilik__";

const DECISION_SUPPORT_KEY = "decision_support";

export const DEFAULT_DECISION_SUPPORT_JSON = {
  hedefAlert: {
    enabled: false,
    modelId: null,
    targetQty: 5000,
    thresholdDailyPct: 80,
    thresholdWeeklyPct: 70,
    weeklyTargetAdet: null,
  },
  weeklyReport: {
    enabled: false,
    recipientsCsv: "",
    sendHourTurkey: 18,
    sendMinuteTurkey: 0,
    sendWeekday: 5,
    lastSentPeriodLabel: null,
    lastError: null,
    lastSentAt: null,
  },
};

/** ISO YYYY-MM-DD + gün delta (UTC takvim bileşeni, tarih etiketi tutarlı) */
function isoAddDaysUtc(iso, deltaDays) {
  const [y, m, d] = String(iso)
    .split("-")
    .map((n) => Number(n));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return iso;
  const x = new Date(Date.UTC(y, m - 1, d));
  x.setUTCDate(x.getUTCDate() + Number(deltaDays) || 0);
  const yy = x.getUTCFullYear();
  const mo = String(x.getUTCMonth() + 1).padStart(2, "0");
  const da = String(x.getUTCDate()).padStart(2, "0");
  return `${yy}-${mo}-${da}`;
}

function utcWeekdaySun0(iso) {
  const [y, m, d] = String(iso)
    .split("-")
    .map((n) => Number(n));
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Pazartesi–Cuma aralığı: `iso` gününü içeren hafta (Pzt=iş günü 1.) */
export function mondayFridayRangeUtcIsoContaining(iso) {
  let wd = utcWeekdaySun0(iso);
  const daysBackMon = wd === 0 ? -6 : 1 - wd;
  const mon = isoAddDaysUtc(iso, daysBackMon);
  const fri = isoAddDaysUtc(mon, 4);
  return { mon, fri };
}

export function istanbulTodayIsoForBusiness() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function aggregateGenelForRangeCombined(startDate, endDate, modelIdRaw) {
  const mid =
    modelIdRaw != null && Number.isFinite(Number(modelIdRaw)) && Number(modelIdRaw) > 0
      ? Number(modelIdRaw)
      : null;
  const hedefRes = await getHedefTakipStageTotals(String(startDate), String(endDate), mid);
  const stages = hedefRes?.stages ?? [];
  const genelTamamlanan =
    stages.length === 0 ? 0 : Math.min(...stages.map((s) => Number(s.total) || 0));
  const weekdays = eachWeekdayIsoInRange(String(startDate), String(endDate));
  return { genelTamamlanan, weekdaysUsed: weekdays.length };
}

/** Ekran yenileme sinyali — hedef veya model değişince bump edilir */
export function bumpEkranRefreshSignal() {
  const ts = String(Date.now());
  return new Promise((resolve, reject) => {
    db.run(
      "INSERT INTO app_kv (k, v) VALUES ('ekran_refresh_ts', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      [ts],
      (err) => (err ? reject(err) : resolve(ts))
    );
  });
}

export function getEkranRefreshSignal() {
  return new Promise((resolve, reject) => {
    db.get("SELECT v FROM app_kv WHERE k = 'ekran_refresh_ts'", [], (err, row) => {
      if (err) return reject(err);
      resolve({ signal: row?.v ?? "0" });
    });
  });
}

const EKRAN1_IZIN_PANOSU_KV = "ekran1_izin_panosu_enabled";

export async function getEkran1IzinPanosuEnabled() {
  const v = await getAppKv(EKRAN1_IZIN_PANOSU_KV);
  if (v === null || v === "") return true;
  return v === "1" || v === "true";
}

export async function setEkran1IzinPanosuEnabled(enabled) {
  const on = Boolean(enabled);
  await setAppKv(EKRAN1_IZIN_PANOSU_KV, on ? "1" : "0");
  await bumpEkranRefreshSignal();
  return { enabled: on };
}

const EKRAN5_BEDEN_TABLOSU_KV = "ekran5_beden_tablosu_enabled";

export async function getEkran5BedenTablosuEnabled() {
  const v = await getAppKv(EKRAN5_BEDEN_TABLOSU_KV);
  if (v === null || v === "") return true;
  return v === "1" || v === "true";
}

export async function setEkran5BedenTablosuEnabled(enabled) {
  const on = Boolean(enabled);
  await setAppKv(EKRAN5_BEDEN_TABLOSU_KV, on ? "1" : "0");
  await bumpEkranRefreshSignal();
  return { enabled: on };
}

export function getAppKv(key) {
  const k = String(key || "").trim() || "?";
  return new Promise((resolve, reject) => {
    db.get("SELECT v FROM app_kv WHERE k = ?", [k], (err, row) => {
      if (err) return reject(err);
      resolve(row?.v ?? null);
    });
  });
}

export function setAppKv(key, jsonStr) {
  const k = String(key || "").trim() || "?";
  const v = typeof jsonStr === "string" ? jsonStr : JSON.stringify(jsonStr ?? {});
  return new Promise((resolve, reject) => {
    db.run("INSERT INTO app_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [k, v], function (err) {
      if (err) return reject(err);
      resolve({ ok: true });
    });
  });
}

export async function getDecisionSupportMerged() {
  const raw = await getAppKv(DECISION_SUPPORT_KEY);
  let parsed = {};
  try {
    parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object") parsed = {};
  } catch {
    parsed = {};
  }

  const out = JSON.parse(JSON.stringify(DEFAULT_DECISION_SUPPORT_JSON));
  if (parsed.hedefAlert && typeof parsed.hedefAlert === "object") {
    Object.assign(out.hedefAlert, parsed.hedefAlert);
  }
  if (parsed.weeklyReport && typeof parsed.weeklyReport === "object") {
    Object.assign(out.weeklyReport, parsed.weeklyReport);
  }
  return out;
}

export async function saveDecisionSupportMerged(patch) {
  const cur = await getDecisionSupportMerged();
  const next = JSON.parse(JSON.stringify(cur));
  if (patch?.hedefAlert && typeof patch.hedefAlert === "object") {
    Object.assign(next.hedefAlert, patch.hedefAlert);
  }
  if (patch?.weeklyReport && typeof patch.weeklyReport === "object") {
    Object.assign(next.weeklyReport, patch.weeklyReport);
  }
  await setAppKv(DECISION_SUPPORT_KEY, JSON.stringify(next));
  return next;
}

/**
 * Günlük: tek güne birleşik aşama toplamlarından yüzde.
 * Haftalık: içinde bulunulan Pazartesi–Cuma için birleşik hedef yüzdesi (tek `getHedefTakipStageTotals`).
 */
export async function evaluateHedefAlertStatus(referenceIsoTurkey /* YYYY-MM-DD */) {
  const settings = await getDecisionSupportMerged();
  const ha = settings.hedefAlert;
  const today = String(referenceIsoTurkey || "").trim() || istanbulTodayIsoForBusiness();
  const weekdayList = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
  const refWd = utcWeekdaySun0(today);
  const isWeekday = refWd !== 0 && refWd !== 6;

  const noopPayload = ({ enabledFlag }) => ({
    hedefAlertEnabled: Boolean(enabledFlag),
    alerts: [],
    daily: undefined,
    weekly: undefined,
    today,
    isWeekday,
    modelId: null,
  });

  if (!ha.enabled) return noopPayload({ enabledFlag: false });

  const modelId =
    ha.modelId != null && Number.isFinite(Number(ha.modelId)) && Number(ha.modelId) > 0
      ? Number(ha.modelId)
      : null;
  const targetQty = Number(ha.targetQty);
  const tDaily = Number(ha.thresholdDailyPct);
  const tWeekly = Number(ha.thresholdWeeklyPct);

  if (!Number.isFinite(targetQty) || targetQty <= 0 || modelId === null) {
    return noopPayload({ enabledFlag: Boolean(ha.enabled) });
  }

  const threshD = Number.isFinite(tDaily) ? Math.min(100, Math.max(0, tDaily)) : 80;
  const threshW = Number.isFinite(tWeekly) ? Math.min(100, Math.max(0, tWeekly)) : 70;

  let weeklyTargetFullWeek = Number(ha.weeklyTargetAdet);
  if (!Number.isFinite(weeklyTargetFullWeek) || weeklyTargetFullWeek <= 0) {
    weeklyTargetFullWeek = targetQty * 5;
  }

  const { mon, fri } = mondayFridayRangeUtcIsoContaining(today);
  const aggToday = await aggregateGenelForRangeCombined(today, today, modelId);
  const pctToday =
    aggToday.genelTamamlanan <= 0 || targetQty <= 0
      ? 0
      : Math.min(100, (aggToday.genelTamamlanan / targetQty) * 100);

  /** Haftanın bugüne kadar (veya tamamlanan Cuma sonuna) kümülatif rakamı — orantılı hedefle karşılaştırılır */
  const rangeEnd = today <= fri ? (today < mon ? mon : today) : fri;
  const aggWeekPartial = await aggregateGenelForRangeCombined(mon, rangeEnd, modelId);
  const weekdaysElapsedMonToToday = Math.max(1, eachWeekdayIsoInRange(mon, rangeEnd).length);
  const expectedWeekProgress =
    weekdaysElapsedMonToToday > 5
      ? weeklyTargetFullWeek
      : (weeklyTargetFullWeek / 5) * weekdaysElapsedMonToToday;
  const pctWeek =
    expectedWeekProgress <= 0
      ? 0
      : Math.min(
          200,
          (aggWeekPartial.genelTamamlanan / expectedWeekProgress) * 100,
        );

  const dailyBreached = isWeekday && pctToday < threshD;
  const weeklyBreached =
    weekdaysElapsedMonToToday > 0 && isWeekday && pctWeek < threshW && today >= mon && today <= fri;

  const alerts = [];
  if (dailyBreached) {
    alerts.push({
      scope: "daily",
      severity: "warning",
      title: `Günlük hedef uyarısı (<%${threshD})`,
      detail: `Genel tamamlanan bugün ${Math.round(pctToday * 10) / 10}%, hedef ${targetQty} üzerinden.`,
      pctRounded: Math.round(pctToday * 10) / 10,
    });
  }
  if (weeklyBreached) {
    alerts.push({
      scope: "weekly",
      severity: "warning",
      title: `Haftalık hedef uyarısı (<%${threshW})`,
      detail: `${mon} – ${rangeEnd} kümülatif yüzdesi beklenene göre %${Math.round(pctWeek * 10) / 10}; haftalık tam hedef çizgisi ${weeklyTargetFullWeek}.`,
      pctRounded: Math.round(pctWeek * 10) / 10,
    });
  }

  return {
    hedefAlertEnabled: true,
    alerts,
    daily: {
      genelTamamlanan: aggToday.genelTamamlanan,
      targetQty,
      percent: pctToday,
      thresholdPercent: threshD,
      breached: dailyBreached,
    },
    weekly: {
      periodStart: mon,
      periodEnd: rangeEnd,
      fullWeekFriday: fri,
      genelTamamlanan: aggWeekPartial.genelTamamlanan,
      expectedProgressQty: Math.round(expectedWeekProgress * 100) / 100,
      weeklyTargetFullWeek,
      weekdaysElapsedMonToToday,
      percentVsExpectedProgress: pctWeek,
      thresholdPercent: threshW,
      breached: weeklyBreached,
    },
    weekdayLabelShort: weekdayList[refWd],
    today,
    isWeekday,
    modelId,
  };
}

/** Takım özeti karşılaştırması (birleştirilmiş saat dilimi sütunları) */
export function getTeamComparisonData({ team1, team2, startDate, endDate }) {
  const t1 = String(team1 || "").trim();
  const t2 = String(team2 || "").trim();
  if (!t1 || !t2 || t1 === t2) {
    return Promise.reject(new Error("İki farklı bölüm seçin"));
  }

  const sumLine = PRODUCTION_SUM_SQL;
  const slotChunks = [
    `COALESCE(SUM(p.t1000), 0) + COALESCE(SUM(p.h0900), 0) + COALESCE(SUM(p.h1000), 0)`,
    `COALESCE(SUM(p.t1300), 0) + COALESCE(SUM(p.h1115), 0) + COALESCE(SUM(p.h1215), 0) + COALESCE(SUM(p.h1300), 0)`,
    `COALESCE(SUM(p.t1600), 0) + COALESCE(SUM(p.h1445), 0) + COALESCE(SUM(p.h1545), 0)`,
    `COALESCE(SUM(p.t1830), 0) + COALESCE(SUM(p.h1700), 0) + COALESCE(SUM(p.h1830), 0)`,
  ];

  return new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.team AS teamCode,
        ${slotChunks[0]} AS t1000,
        ${slotChunks[1]} AS t1300,
        ${slotChunks[2]} AS t1600,
        ${slotChunks[3]} AS t1830,
        COALESCE(SUM(${sumLine}), 0) AS total,
        COUNT(DISTINCT p.production_date) AS activeDays
      FROM workers w
      LEFT JOIN production_entries p ON p.worker_id = w.id
        AND p.production_date BETWEEN ? AND ?
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      WHERE w.team IN (?, ?)
      GROUP BY w.team
      `,
      [startDate, endDate, t1, t2],
      (err, teamRows) => {
        if (err) return reject(err);

        db.all(
          `
          SELECT
            p.production_date AS date,
            w.team AS teamCode,
            SUM(${sumLine}) AS production
          FROM production_entries p
          JOIN workers w ON w.id = p.worker_id
          WHERE p.production_date BETWEEN ? AND ?
            AND w.team IN (?, ?)
            AND (w.created_at IS NULL OR w.created_at <= p.production_date)
            AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
          GROUP BY p.production_date, w.team
          ORDER BY p.production_date ASC
          `,
          [startDate, endDate, t1, t2],
          (err2, dailyRows) => {
            if (err2) return reject(err2);

            const toNum = (v) => Number(v) || 0;
            const findRow = (code) =>
              teamRows.find((r) => String(r.teamCode) === String(code)) ?? null;

            const fmtTeam = (code, row) =>
              row
                ? {
                    teamCode: String(code),
                    name: "", // frontend doldurur
                    team: String(code),
                    process: "",
                    t1000: toNum(row.t1000),
                    t1300: toNum(row.t1300),
                    t1600: toNum(row.t1600),
                    t1830: toNum(row.t1830),
                    total: toNum(row.total),
                    activeDays: toNum(row.activeDays),
                  }
                : {
                    teamCode: String(code),
                    name: "",
                    team: String(code),
                    process: "",
                    t1000: 0,
                    t1300: 0,
                    t1600: 0,
                    t1830: 0,
                    total: 0,
                    activeDays: 0,
                  };

            const dateMap = new Map();
            for (const row of dailyRows || []) {
              const ds = row.date;
              if (!dateMap.has(ds)) dateMap.set(ds, { date: ds, w1: 0, w2: 0 });
              const entry = dateMap.get(ds);
              if (String(row.teamCode) === t1) entry.w1 = toNum(row.production);
              if (String(row.teamCode) === t2) entry.w2 = toNum(row.production);
            }

            resolve({
              teamCodes: [t1, t2],
              worker1: fmtTeam(t1, findRow(t1)),
              worker2: fmtTeam(t2, findRow(t2)),
              daily: [...dateMap.values()],
            });
          }
        );
      }
    );
  });
}

/** İki tarih aralığının tamamında bölüm + fabrika üretimi */
export function getDualRangeFactoryTotals(range1Start, range1End, range2Start, range2End) {
  const sumLine = PRODUCTION_SUM_SQL;
  const ranges = [
    { key: "r1", s: range1Start, e: range1End },
    { key: "r2", s: range2Start, e: range2End },
  ];

  const runTeamBreakdown = (s, e) =>
    new Promise((resolve, reject) => {
      db.all(
        `
        SELECT
          w.team AS teamCode,
          COALESCE(SUM(${sumLine}), 0) AS total,
          COUNT(DISTINCT p.production_date) AS activeDays
        FROM production_entries p
        JOIN workers w ON w.id = p.worker_id
        WHERE p.production_date BETWEEN ? AND ?
          AND (w.created_at IS NULL OR w.created_at <= p.production_date)
          AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
        GROUP BY w.team
        ORDER BY total DESC
        `,
        [s, e],
        (err, rows) => {
          if (err) return reject(err);
          resolve(rows || []);
        }
      );
    });

  const runGrand = (s, e) =>
    new Promise((resolve, reject) => {
      db.get(
        `
        SELECT
          COALESCE(SUM(${sumLine}), 0) AS grandTotal,
          COUNT(DISTINCT p.production_date) AS distinctDays
        FROM production_entries p
        JOIN workers w ON w.id = p.worker_id
        WHERE p.production_date BETWEEN ? AND ?
          AND (w.created_at IS NULL OR w.created_at <= p.production_date)
          AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
        `,
        [s, e],
        (err, row) => {
          if (err) return reject(err);
          resolve({
            grandTotal: Number(row?.grandTotal) || 0,
            distinctDays: Number(row?.distinctDays) || 0,
          });
        }
      );
    });

  return Promise.all(
    ranges.map(async ({ key, s, e }) => {
      const [teams, grand] = await Promise.all([runTeamBreakdown(s, e), runGrand(s, e)]);
      return {
        key,
        startDate: s,
        endDate: e,
        grandTotal: grand.grandTotal,
        distinctDays: grand.distinctDays,
        teams,
      };
    }),
  ).then(([a, b]) => ({ period1: a, period2: b }));
}

/** Haftalık özet için: bölüm toplamları, model kullanımı, düşük verimlilik (genel dk hedefleri) */
export async function gatherWeeklyBriefingPayload(startIso, endIso) {
  const sumLine = PRODUCTION_SUM_SQL;

  const teamTotals = await new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.team AS teamCode,
        COALESCE(SUM(${sumLine}), 0) AS totalProduction
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.production_date BETWEEN ? AND ?
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      GROUP BY w.team
      ORDER BY totalProduction DESC
      `,
      [startIso, endIso],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      },
    );
  });

  const modelUsage = await new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        TRIM(COALESCE(product_model, '')) AS modelCode,
        COUNT(*) AS daysCount
      FROM daily_product_meta
      WHERE production_date BETWEEN ? AND ?
      GROUP BY TRIM(COALESCE(product_model, ''))
      HAVING LENGTH(TRIM(COALESCE(product_model, ''))) > 0
      ORDER BY daysCount DESC
      LIMIT 25
      `,
      [startIso, endIso],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      },
    );
  });

  const dkRows = await getProsesVeriRows(GENEL_VERIMLILIK_MODEL_CODE_SERVER).catch(() => []);
  const dkMap = {};
  for (const r of dkRows || []) {
    dkMap[`${String(r.teamCode)}|${String(r.processName).trim()}`] = Number(r.dkAdet) || 0;
  }

  const workerAgg = await new Promise((resolve, reject) => {
    db.all(
      `
      SELECT
        w.id AS workerId,
        w.name AS name,
        w.team AS team,
        w.process AS process,
        COALESCE(SUM(${sumLine}), 0) AS total,
        COUNT(DISTINCT p.production_date) AS activeDays
      FROM production_entries p
      JOIN workers w ON w.id = p.worker_id
      WHERE p.production_date BETWEEN ? AND ?
        AND (w.created_at IS NULL OR w.created_at <= p.production_date)
        AND (w.deleted_at IS NULL OR w.deleted_at > p.production_date)
      GROUP BY w.id
      HAVING SUM(${sumLine}) > 0
      `,
      [startIso, endIso],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      },
    );
  });

  const efficiencies = [];
  for (const r of workerAgg) {
    const key = `${String(r.team)}|${String(r.process).trim()}`;
    const dk = dkMap[key] || 0;
    const gunluk = dk * 60 * 9;
    if (gunluk <= 0) continue;
    const ad = Number(r.activeDays) || 1;
    const dailyAvg = Number(r.total) / ad;
    const pct = Math.min(100, Math.round((dailyAvg / gunluk) * 100));
    efficiencies.push({
      workerId: r.workerId,
      name: r.name,
      team: r.team,
      process: r.process,
      total: Number(r.total) || 0,
      activeDays: ad,
      efficiencyPct: pct,
    });
  }
  efficiencies.sort((a, b) => a.efficiencyPct - b.efficiencyPct);

  const teamLabels = await new Promise((resolve, reject) => {
    db.all("SELECT code, label FROM teams", [], (e, rows) => {
      if (e) return reject(e);
      resolve(Object.fromEntries((rows || []).map((x) => [x.code, x.label])));
    });
  });

  return {
    periodLabel: `${startIso} … ${endIso}`,
    teamTotals,
    teamLabels,
    modelUsage,
    lowestEfficiency: efficiencies.slice(0, 20),
    generatedAt: new Date().toISOString(),
  };
}

// ─── Ütü–Paket (ayrı hat; ana üretim tablosundan bağımsız) ───────────────────

export const UTU_PAKET_STAGES = ["optik", "utu", "paketleme"];
export const UTU_PAKET_SLOT_KEYS = [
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
/** Manuel paketleme ek adet beden satırı (utu_paket_slot_beden.slot_key = ek) */
export const PAKETLEME_EK_SLOT_KEY = "ek";
export const UTU_PAKET_SIZE_CODES = ["XS", "S", "M", "L", "XL"];
export const UTU_PAKET_SIZE_CODE_2XL = "2XL";
export const UTU_PAKET_ALL_SIZE_CODES = [...UTU_PAKET_SIZE_CODES, UTU_PAKET_SIZE_CODE_2XL];

function emptyPaketlemeSlotBedenGrid() {
  return Object.fromEntries(
    UTU_PAKET_SLOT_KEYS.map((k) => [
      k,
      Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0])),
    ])
  );
}

function parsePaketlemeEkBedenRows(rows) {
  const out = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
  for (const r of rows || []) {
    if (String(r.slot_key || "").trim() !== PAKETLEME_EK_SLOT_KEY) continue;
    const sizeCode = String(r.size_code || "").trim();
    if (!UTU_PAKET_ALL_SIZE_CODES.includes(sizeCode)) continue;
    out[sizeCode] = Math.max(0, Math.floor(Number(r.count) || 0));
  }
  return out;
}

function parsePaketlemeSlotBedenRows(rows) {
  const grid = emptyPaketlemeSlotBedenGrid();
  for (const r of rows || []) {
    const slotKey = String(r.slot_key || "").trim();
    const sizeCode = String(r.size_code || "").trim();
    if (!slotKey || !sizeCode || !grid[slotKey]) continue;
    grid[slotKey][sizeCode] = Math.max(0, Math.floor(Number(r.count) || 0));
  }
  return grid;
}

function syncPaketlemeStagesFromSlotBeden(stages, slotBeden) {
  const paketleme = { ...(stages?.paketleme || emptyUtuPaketSlots()) };
  for (const k of UTU_PAKET_SLOT_KEYS) {
    const row = slotBeden?.[k] || {};
    paketleme[k] = UTU_PAKET_ALL_SIZE_CODES.reduce(
      (s, c) => s + Math.max(0, Math.floor(Number(row[c]) || 0)),
      0
    );
  }
  return { ...stages, paketleme };
}

function aggregateDailyBedenFromSlotBeden(slotBeden, ekBeden) {
  const beden = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
  for (const k of UTU_PAKET_SLOT_KEYS) {
    const row = slotBeden?.[k] || {};
    for (const c of UTU_PAKET_ALL_SIZE_CODES) {
      beden[c] += Math.max(0, Math.floor(Number(row[c]) || 0));
    }
  }
  for (const c of UTU_PAKET_ALL_SIZE_CODES) {
    beden[c] += Math.max(0, Math.floor(Number(ekBeden?.[c]) || 0));
  }
  return beden;
}

function paketlemeEkBedenHasData(ekBeden) {
  if (!ekBeden || typeof ekBeden !== "object") return false;
  for (const c of UTU_PAKET_ALL_SIZE_CODES) {
    if (Math.max(0, Math.floor(Number(ekBeden[c]) || 0)) > 0) return true;
  }
  return false;
}

function sumPaketlemeEkBeden(ekBeden) {
  return UTU_PAKET_ALL_SIZE_CODES.reduce((s, c) => s + Math.max(0, Math.floor(Number(ekBeden?.[c]) || 0)), 0);
}

function parsePaketlemeEkBedenPayload(raw) {
  const out = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
  if (!raw || typeof raw !== "object") return out;
  for (const c of UTU_PAKET_ALL_SIZE_CODES) {
    out[c] = Math.max(0, Math.floor(Number(raw[c]) || 0));
  }
  return out;
}

function paketlemeSlotBedenHasData(slotBeden) {
  if (!slotBeden || typeof slotBeden !== "object") return false;
  for (const k of UTU_PAKET_SLOT_KEYS) {
    const row = slotBeden[k] || {};
    for (const c of UTU_PAKET_ALL_SIZE_CODES) {
      if (Math.max(0, Math.floor(Number(row[c]) || 0)) > 0) return true;
    }
  }
  return false;
}

function parsePaketlemeSlotBedenPayload(raw) {
  const grid = emptyPaketlemeSlotBedenGrid();
  if (!raw || typeof raw !== "object") return grid;
  for (const k of UTU_PAKET_SLOT_KEYS) {
    const row = raw[k];
    if (!row || typeof row !== "object") continue;
    for (const c of UTU_PAKET_ALL_SIZE_CODES) {
      grid[k][c] = Math.max(0, Math.floor(Number(row[c]) || 0));
    }
  }
  return grid;
}

async function savePaketlemeSlotBeden(date, slotBeden) {
  const d = String(date || "").trim();
  if (!d) return;
  await dbRun(`DELETE FROM utu_paket_slot_beden WHERE production_date = ?`, [d]);
  if (!paketlemeSlotBedenHasData(slotBeden)) return;
  for (const k of UTU_PAKET_SLOT_KEYS) {
    const row = slotBeden[k] || {};
    for (const c of UTU_PAKET_ALL_SIZE_CODES) {
      const n = Math.max(0, Math.floor(Number(row[c]) || 0));
      if (n > 0) {
        await dbRun(
          `INSERT INTO utu_paket_slot_beden (production_date, slot_key, size_code, count)
           VALUES (?, ?, ?, ?)`,
          [d, k, c, n]
        );
      }
    }
  }
}

const emptyUtuPaketSlots = () =>
  Object.fromEntries(UTU_PAKET_SLOT_KEYS.map((k) => [k, 0]));

function rowToUtuPaketSlots(row) {
  const out = emptyUtuPaketSlots();
  if (!row) return out;
  for (const k of UTU_PAKET_SLOT_KEYS) {
    out[k] = Number(row[k]) || 0;
  }
  return out;
}

function parseTakipsanPackagesJson(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((row) => {
        if (!row || typeof row !== "object") return null;
        return {
          packageNo: String(row.packageNo ?? row.package_no ?? "").trim(),
          items: Math.max(0, Math.floor(Number(row.items) || 0)),
          status: String(row.status ?? "").trim(),
          size: String(row.size ?? "").trim().toUpperCase(),
          createdAt: String(row.createdAt ?? row.created_at ?? "").trim(),
        };
      })
      .filter((row) => row && row.packageNo);
  } catch {
    return [];
  }
}

function serializeTakipsanPackages(packages) {
  if (!Array.isArray(packages) || packages.length === 0) return null;
  const rows = packages
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const packageNo = String(row.packageNo ?? row.package_no ?? "").trim();
      if (!packageNo) return null;
      return {
        packageNo,
        items: Math.max(0, Math.floor(Number(row.items) || 0)),
        status: String(row.status ?? "").trim(),
        size: String(row.size ?? "").trim().toUpperCase(),
        createdAt: String(row.createdAt ?? row.created_at ?? "").trim(),
      };
    })
    .filter(Boolean);
  return rows.length > 0 ? JSON.stringify(rows) : null;
}

function packageCreatedOnDateIso(createdAt, dateIso) {
  const m = String(createdAt || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] === dateIso : false;
}

function packageDateFromCreatedAt(createdAt) {
  const m = String(createdAt || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/** Ekran 1 Genel İlerleme: ütü-paket hedefi, kümülatif paketlenen, bugün üretilen */
export async function getUtuPaketEkran1Summary(date) {
  const day = await getUtuPaketDay(date);
  const target = Math.max(
    0,
    Math.floor(Number(day.packagingTarget) || Number(day.takipsan?.orderQuantity) || 0)
  );

  const startRow = await dbGet(
    `SELECT MIN(production_date) AS dataStartDate
     FROM utu_paket_meta
     WHERE takipsan_synced_at IS NOT NULL OR packaging_target > 0`
  );
  const dataStartDate = startRow?.dataStartDate ? String(startRow.dataStartDate) : null;

  let packages = day.takipsan?.packages || [];
  if (!packages.length) {
    const pkgRow = await dbGet(
      `SELECT takipsan_packages_json AS json
       FROM utu_paket_meta
       WHERE takipsan_packages_json IS NOT NULL AND TRIM(takipsan_packages_json) != ''
       ORDER BY production_date DESC
       LIMIT 1`
    );
    packages = parseTakipsanPackagesJson(pkgRow?.json);
  }

  const rangeStart = dataStartDate || date;
  let todayProduced = 0;
  let totalCompleted = 0;

  for (const pkg of packages) {
    const items = Math.max(0, Math.floor(Number(pkg.items) || 0));
    if (items <= 0) continue;
    const pkgDate = packageDateFromCreatedAt(pkg.createdAt);
    if (pkgDate && pkgDate >= rangeStart && pkgDate <= date) {
      totalCompleted += items;
    }
    if (packageCreatedOnDateIso(pkg.createdAt, date)) {
      todayProduced += items;
    }
  }

  if (totalCompleted === 0) {
    totalCompleted = Math.max(0, Math.floor(Number(day.takipsan?.readCount) || 0));
  }

  return {
    date,
    target,
    totalCompleted,
    todayProduced,
    dataStartDate,
    hasUtuPaketData: Boolean(dataStartDate || target > 0 || packages.length > 0 || totalCompleted > 0),
  };
}

export function getUtuPaketDay(date) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim, ek_once
       FROM utu_paket_slots WHERE production_date = ?`,
      [date],
      (slotErr, slotRows) => {
        if (slotErr) return reject(slotErr);
        db.all(
          `SELECT size_code, count FROM utu_paket_beden WHERE production_date = ? ORDER BY size_code`,
          [date],
          (bedenErr, bedenRows) => {
            if (bedenErr) return reject(bedenErr);
            db.get(
              `SELECT packaging_target, takipsan_package_count, takipsan_synced_at, takipsan_order_code, takipsan_packages_json, model_reference_date,
                      model_id AS modelId, product_name AS utuProductName, product_model AS utuProductModel
               FROM utu_paket_meta WHERE production_date = ?`,
              [date],
              (metaErr, metaRow) => {
                if (metaErr) return reject(metaErr);
                db.all(
                  `SELECT slot_key, size_code, count FROM utu_paket_slot_beden WHERE production_date = ? ORDER BY slot_key, size_code`,
                  [date],
                  (slotBedenErr, slotBedenRows) => {
                    if (slotBedenErr) return reject(slotBedenErr);
                const stages = {};
                const stageEkSayim = {};
                const stageEkOnce = {};
                for (const st of UTU_PAKET_STAGES) {
                  const row = (slotRows || []).find((r) => r.stage === st);
                  stages[st] = rowToUtuPaketSlots(row);
                  stageEkSayim[st] = Number(row?.ek_sayim) || 0;
                  stageEkOnce[st] = Number(row?.ek_once) || 0;
                }
                const paketlemeSlotBeden = parsePaketlemeSlotBedenRows(slotBedenRows);
                const paketlemeEkBeden = parsePaketlemeEkBedenRows(slotBedenRows);
                const paketlemeSlotSum = UTU_PAKET_SLOT_KEYS.reduce(
                  (s, k) => s + (Number(stages.paketleme?.[k]) || 0),
                  0
                );
                if (paketlemeSlotBedenHasData(paketlemeSlotBeden) && paketlemeSlotSum === 0) {
                  stages.paketleme = syncPaketlemeStagesFromSlotBeden(stages, paketlemeSlotBeden).paketleme;
                }
                if (paketlemeEkBedenHasData(paketlemeEkBeden)) {
                  stageEkSayim.paketleme = sumPaketlemeEkBeden(paketlemeEkBeden);
                }
                const beden = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
                for (const r of bedenRows || []) {
                  const code = String(r.size_code || "").trim();
                  if (code) beden[code] = Number(r.count) || 0;
                }
                const bedenSum = Object.values(beden).reduce(
                  (s, v) => s + Math.max(0, Math.floor(Number(v) || 0)),
                  0
                );
                if (
                  bedenSum === 0 &&
                  (paketlemeSlotBedenHasData(paketlemeSlotBeden) ||
                    paketlemeEkBedenHasData(paketlemeEkBeden))
                ) {
                  Object.assign(
                    beden,
                    aggregateDailyBedenFromSlotBeden(paketlemeSlotBeden, paketlemeEkBeden)
                  );
                }
                const packagingTarget = Math.max(
                  0,
                  Math.floor(Number(metaRow?.packaging_target) || 0)
                );
                const packages = parseTakipsanPackagesJson(metaRow?.takipsan_packages_json);
                const slotReadCount = UTU_PAKET_SLOT_KEYS.reduce(
                  (s, k) => s + (Number(stages.paketleme?.[k]) || 0),
                  0
                );
                const packageItemSum = (packages || []).reduce(
                  (s, p) => s + Math.max(0, Math.floor(Number(p?.items) || 0)),
                  0
                );
                const readCount = Math.max(slotReadCount, packageItemSum);
                const modelReferenceDate = metaRow?.model_reference_date
                  ? String(metaRow.model_reference_date)
                  : String(date);
                const utuPaketModel =
                  metaRow?.modelId != null && Number.isFinite(Number(metaRow.modelId))
                    ? {
                        modelId: Number(metaRow.modelId),
                        productName: String(metaRow.utuProductName || ""),
                        productModel: String(metaRow.utuProductModel || ""),
                      }
                    : null;
                resolve({
                  date,
                  modelReferenceDate,
                  utuPaketModel,
                  stages,
                  stageEkSayim,
                  stageEkOnce,
                  beden,
                  paketlemeSlotBeden,
                  paketlemeEkBeden,
                  packagingTarget,
                  takipsan: {
                    packageCount: Math.max(
                      0,
                      Math.floor(Number(metaRow?.takipsan_package_count) || 0)
                    ),
                    readCount,
                    orderQuantity: packagingTarget,
                    orderCode: String(metaRow?.takipsan_order_code || "").trim(),
                    syncedAt: metaRow?.takipsan_synced_at || null,
                    packages,
                  },
                });
                  }
                );
              }
            );
          }
        );
      }
    );
  });
}

export function setUtuPaketModelReferenceDate(productionDate, modelReferenceDate) {
  const date = String(productionDate).trim();
  const ref = String(modelReferenceDate || productionDate).trim();
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO utu_paket_meta (production_date, packaging_target, model_reference_date)
       VALUES (?, 0, ?)
       ON CONFLICT(production_date) DO UPDATE SET model_reference_date = excluded.model_reference_date`,
      [date, ref],
      (err) => (err ? reject(err) : resolve({ ok: true, modelReferenceDate: ref }))
    );
  });
}

export function saveUtuPaketDay(date, payload) {
  const stagesIn = payload?.stages && typeof payload.stages === "object" ? { ...payload.stages } : {};
  let bedenIn = payload?.beden && typeof payload.beden === "object" ? { ...payload.beden } : {};
  const paketlemeSlotBeden = parsePaketlemeSlotBedenPayload(payload?.paketlemeSlotBeden);
  const paketlemeEkBeden = parsePaketlemeEkBedenPayload(payload?.paketlemeEkBeden);
  const legacySlotBedenSave =
    paketlemeSlotBedenHasData(paketlemeSlotBeden) || paketlemeEkBedenHasData(paketlemeEkBeden);
  if (legacySlotBedenSave) {
    if (paketlemeSlotBedenHasData(paketlemeSlotBeden)) {
      stagesIn.paketleme = syncPaketlemeStagesFromSlotBeden(stagesIn, paketlemeSlotBeden).paketleme;
    }
    bedenIn = aggregateDailyBedenFromSlotBeden(paketlemeSlotBeden, paketlemeEkBeden);
  }
  const takipsanSync = payload?.takipsanSyncedAt != null;
  const z = (n) => Math.max(0, Math.floor(Number(n) || 0));

  return new Promise((resolve, reject) => {
    db.get(
      `SELECT packaging_target, takipsan_package_count, takipsan_synced_at, takipsan_order_code, takipsan_packages_json, model_reference_date,
              model_id, product_name, product_model
       FROM utu_paket_meta WHERE production_date = ?`,
      [date],
      (metaReadErr, metaRow) => {
        if (metaReadErr) return reject(metaReadErr);

        const packagingTarget = takipsanSync
          ? z(payload?.packagingTarget)
          : z(metaRow?.packaging_target);
        let takipsanPackageCount = takipsanSync
          ? z(payload?.takipsanPackageCount)
          : z(metaRow?.takipsan_package_count);
        let takipsanOrderCode = takipsanSync
          ? String(payload?.takipsanOrderCode || "").trim()
          : String(metaRow?.takipsan_order_code || "").trim();
        let takipsanSyncedAt = takipsanSync
          ? String(payload.takipsanSyncedAt)
          : metaRow?.takipsan_synced_at || null;
        let takipsanPackagesJson = takipsanSync
          ? serializeTakipsanPackages(payload?.takipsanPackages)
          : metaRow?.takipsan_packages_json || null;

        const paketlemeSlots = stagesIn.paketleme || {};
        const paketlemeSlotSum = UTU_PAKET_SLOT_KEYS.reduce((s, k) => s + z(paketlemeSlots[k]), 0);
        const paketlemeEk =
          payload?.stageEkSayim && typeof payload.stageEkSayim === "object"
            ? z(payload.stageEkSayim.paketleme)
            : legacySlotBedenSave && paketlemeEkBedenHasData(paketlemeEkBeden)
              ? sumPaketlemeEkBeden(paketlemeEkBeden)
              : 0;
        const manualPaketlemeEntry =
          !takipsanSync &&
          (paketlemeSlotSum + paketlemeEk > 0 ||
            legacySlotBedenSave ||
            Object.values(bedenIn).some((v) => z(v) > 0));
        if (manualPaketlemeEntry) {
          takipsanPackageCount = 0;
          takipsanOrderCode = "";
          takipsanSyncedAt = null;
          takipsanPackagesJson = null;
        }
        const modelReferenceDate =
          payload?.modelReferenceDate !== undefined
            ? String(payload.modelReferenceDate || date).trim()
            : metaRow?.model_reference_date
              ? String(metaRow.model_reference_date)
              : String(date);
        const modelId =
          metaRow?.model_id != null && Number.isFinite(Number(metaRow.model_id))
            ? Number(metaRow.model_id)
            : null;
        const utuProductName =
          metaRow?.product_name != null ? String(metaRow.product_name) : "";
        const utuProductModel =
          metaRow?.product_model != null ? String(metaRow.product_model) : "";

        db.serialize(() => {
      db.run("BEGIN", (beginErr) => {
        if (beginErr) return reject(beginErr);

        let stageEkSayimIn =
          payload?.stageEkSayim && typeof payload.stageEkSayim === "object"
            ? { ...payload.stageEkSayim }
            : null;
        if (legacySlotBedenSave && paketlemeEkBedenHasData(paketlemeEkBeden)) {
          if (!stageEkSayimIn) stageEkSayimIn = {};
          stageEkSayimIn.paketleme = sumPaketlemeEkBeden(paketlemeEkBeden);
        } else if (
          legacySlotBedenSave &&
          payload?.paketlemeEkBeden &&
          typeof payload.paketlemeEkBeden === "object" &&
          stageEkSayimIn
        ) {
          stageEkSayimIn.paketleme = 0;
        }

        const slotStmt = db.prepare(
          `INSERT INTO utu_paket_slots (
            production_date, stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(production_date, stage) DO UPDATE SET
            h0900 = excluded.h0900,
            h1000 = excluded.h1000,
            h1115 = excluded.h1115,
            h1215 = excluded.h1215,
            h1300 = excluded.h1300,
            h1445 = excluded.h1445,
            h1545 = excluded.h1545,
            h1700 = excluded.h1700,
            h1830 = excluded.h1830`
        );

        for (const stage of UTU_PAKET_STAGES) {
          const slots = stagesIn[stage] || {};
          const vals = UTU_PAKET_SLOT_KEYS.map((k) => z(slots[k]));
          slotStmt.run([date, stage, ...vals]);
        }

        slotStmt.finalize((slotFinalErr) => {
          if (slotFinalErr) {
            db.run("ROLLBACK");
            return reject(slotFinalErr);
          }

          // ek_sayim / ek_once: mevcut slot satırını güncelle (takipsan sync'ini etkilemez)
          const stageEkOnceIn =
            payload?.stageEkOnce && typeof payload.stageEkOnce === "object"
              ? { ...payload.stageEkOnce }
              : null;
          if (stageEkSayimIn || stageEkOnceIn) {
            for (const stage of UTU_PAKET_STAGES) {
              const sets = [];
              const vals = [date, stage];
              if (stageEkSayimIn && stage in stageEkSayimIn) {
                sets.push("ek_sayim");
                vals.push(z(stageEkSayimIn[stage]));
              }
              if (stageEkOnceIn && stage in stageEkOnceIn) {
                sets.push("ek_once");
                vals.push(z(stageEkOnceIn[stage]));
              }
              if (sets.length === 0) continue;
              const columns = ["production_date", "stage", ...sets];
              const placeholders = columns.map(() => "?").join(", ");
              const updates = sets.map((col) => `${col} = excluded.${col}`).join(", ");
              db.run(
                `INSERT INTO utu_paket_slots (${columns.join(", ")})
                 VALUES (${placeholders})
                 ON CONFLICT(production_date, stage) DO UPDATE SET ${updates}`,
                vals
              );
            }
          }

          db.run(`DELETE FROM utu_paket_beden WHERE production_date = ?`, [date], (delErr) => {
            if (delErr) {
              db.run("ROLLBACK");
              return reject(delErr);
            }

            const bedenEntries = Object.entries(bedenIn).filter(([, v]) => z(v) > 0);
            const commitSlotBeden = (onDone) => {
              db.run(`DELETE FROM utu_paket_slot_beden WHERE production_date = ?`, [date], (delSbErr) => {
                if (delSbErr) {
                  db.run("ROLLBACK");
                  return reject(delSbErr);
                }
                if (!legacySlotBedenSave) {
                  onDone();
                  return;
                }
                const sbStmt = db.prepare(
                  `INSERT INTO utu_paket_slot_beden (production_date, slot_key, size_code, count) VALUES (?, ?, ?, ?)`
                );
                for (const k of UTU_PAKET_SLOT_KEYS) {
                  const row = paketlemeSlotBeden[k] || {};
                  for (const c of UTU_PAKET_ALL_SIZE_CODES) {
                    const n = z(row[c]);
                    if (n > 0) sbStmt.run([date, k, c, n]);
                  }
                }
                for (const c of UTU_PAKET_ALL_SIZE_CODES) {
                  const n = z(paketlemeEkBeden[c]);
                  if (n > 0) sbStmt.run([date, PAKETLEME_EK_SLOT_KEY, c, n]);
                }
                sbStmt.finalize((sbFinalErr) => {
                  if (sbFinalErr) {
                    db.run("ROLLBACK");
                    return reject(sbFinalErr);
                  }
                  onDone();
                });
              });
            };
            const commitMeta = () => {
              db.run(
                `INSERT INTO utu_paket_meta (
                  production_date, packaging_target, takipsan_package_count, takipsan_synced_at, takipsan_order_code, takipsan_packages_json, model_reference_date, model_id, product_name, product_model
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(production_date) DO UPDATE SET
                  packaging_target = excluded.packaging_target,
                  takipsan_package_count = excluded.takipsan_package_count,
                  takipsan_synced_at = excluded.takipsan_synced_at,
                  takipsan_order_code = excluded.takipsan_order_code,
                  takipsan_packages_json = COALESCE(excluded.takipsan_packages_json, utu_paket_meta.takipsan_packages_json),
                  model_reference_date = COALESCE(utu_paket_meta.model_reference_date, excluded.model_reference_date),
                  model_id = COALESCE(utu_paket_meta.model_id, excluded.model_id),
                  product_name = COALESCE(NULLIF(utu_paket_meta.product_name, ''), excluded.product_name),
                  product_model = COALESCE(NULLIF(utu_paket_meta.product_model, ''), excluded.product_model)`,
                [date, packagingTarget, takipsanPackageCount, takipsanSyncedAt, takipsanOrderCode, takipsanPackagesJson, modelReferenceDate, modelId, utuProductName, utuProductModel],
                (metaErr) => {
                  if (metaErr) {
                    db.run("ROLLBACK");
                    return reject(metaErr);
                  }
                  db.run("COMMIT", (commitErr) => {
                    if (commitErr) return reject(commitErr);
                    resolve({ ok: true });
                  });
                }
              );
            };
            if (bedenEntries.length === 0) {
              commitSlotBeden(commitMeta);
              return;
            }

            const bedenStmt = db.prepare(
              `INSERT INTO utu_paket_beden (production_date, size_code, count) VALUES (?, ?, ?)`
            );
            for (const [sizeCode, count] of bedenEntries) {
              const code = String(sizeCode).trim();
              if (!code) continue;
              bedenStmt.run([date, code, z(count)]);
            }
            bedenStmt.finalize((bedenFinalErr) => {
              if (bedenFinalErr) {
                db.run("ROLLBACK");
                return reject(bedenFinalErr);
              }
              commitSlotBeden(commitMeta);
            });
          });
        });
      });
        });
      }
    );
  });
}

function sumUtuPaketSlotRow(row) {
  if (!row) return 0;
  const slotSum = UTU_PAKET_SLOT_KEYS.reduce((s, k) => s + (Number(row[k]) || 0), 0);
  return slotSum + (Number(row.ek_sayim) || 0);
}

/** Önceki gün farkı günlük satıra yazılmaz; dönem toplamına ayrıca eklenir. */
function sumEkOnceByStage(rows) {
  const out = Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0]));
  for (const r of rows || []) {
    if (!Object.prototype.hasOwnProperty.call(out, r.stage)) continue;
    out[r.stage] += Math.max(0, Math.floor(Number(r.ek_once) || 0));
  }
  return out;
}

/** Takipsan sync'in tek slota yazdığı kümülatif adet kalıbı (manuel beden yok) */
function isLikelyTakipsanGhostPaketlemeRow(row) {
  if (!row) return false;
  const slotSum = UTU_PAKET_SLOT_KEYS.reduce((s, k) => s + (Number(row[k]) || 0), 0);
  const ek = Math.max(0, Math.floor(Number(row.ek_sayim) || 0));
  if (slotSum + ek <= 0) return false;
  const nonZeroSlots = UTU_PAKET_SLOT_KEYS.filter((k) => Number(row[k]) > 0).length;
  return nonZeroSlots === 1 && ek === 0;
}

/**
 * Oturum paketleme toplamı: Takipsan günlerinde kümülatif okuma tekrar toplanmaz;
 * manuel günlerde günlük artışlar toplanır (aynı kümülatif değer tekrar sayılmaz).
 */
function computePaketlemePeriodTotal(dailyMap, dates, metaByDate) {
  let total = 0;
  let takipsanRunningMax = 0;
  const manualDayTotals = [];

  for (const d of dates) {
    const dayTotal = Math.max(0, Math.floor(Number(dailyMap.get(d)?.stages?.paketleme) || 0));
    if (dayTotal <= 0) continue;
    const synced = Boolean(String(metaByDate.get(d) || "").trim());
    if (synced) {
      total += Math.max(0, dayTotal - takipsanRunningMax);
      takipsanRunningMax = Math.max(takipsanRunningMax, dayTotal);
    } else {
      manualDayTotals.push(dayTotal);
    }
  }

  if (manualDayTotals.length === 0) return total;

  const manualSum = manualDayTotals.reduce((s, n) => s + n, 0);
  const manualMax = Math.max(...manualDayTotals);
  const freq = new Map();
  for (const n of manualDayTotals) {
    freq.set(n, (freq.get(n) || 0) + 1);
  }
  const dominantCount = Math.max(...freq.values());
  const looksCumulativeDuplicate =
    manualDayTotals.length >= 3 &&
    dominantCount >= Math.ceil(manualDayTotals.length * 0.5) &&
    manualSum > manualMax * 2;

  total += looksCumulativeDuplicate ? manualMax : manualSum;
  return total;
}

/** Oturum beden toplamı: aynı gün tekrarı kümülatif snapshot ise toplanmaz */
function computeBedenPeriodTotals(dailyMap, dates) {
  const totals = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
  const daySnapshots = [];

  for (const d of dates) {
    const day = dailyMap.get(d);
    if (!day) continue;
    const sum = UTU_PAKET_ALL_SIZE_CODES.reduce(
      (s, code) => s + Math.max(0, Math.floor(Number(day.beden?.[code]) || 0)),
      0
    );
    if (sum > 0) daySnapshots.push({ beden: day.beden, sum });
  }

  if (daySnapshots.length === 0) return totals;

  const sumAll = daySnapshots.reduce((s, row) => s + row.sum, 0);
  const maxSum = Math.max(...daySnapshots.map((row) => row.sum));
  const freq = new Map();
  for (const row of daySnapshots) {
    freq.set(row.sum, (freq.get(row.sum) || 0) + 1);
  }
  const dominantCount = Math.max(...freq.values());
  const looksCumulativeDuplicate =
    daySnapshots.length >= 3 &&
    dominantCount >= Math.ceil(daySnapshots.length * 0.5) &&
    sumAll > maxSum * 2;

  if (looksCumulativeDuplicate) {
    const best = daySnapshots.reduce((a, b) => (b.sum >= a.sum ? b : a));
    for (const code of UTU_PAKET_ALL_SIZE_CODES) {
      totals[code] = Math.max(0, Math.floor(Number(best.beden?.[code]) || 0));
    }
    return totals;
  }

  for (const d of dates) {
    const day = dailyMap.get(d);
    if (!day) continue;
    for (const code of UTU_PAKET_ALL_SIZE_CODES) {
      totals[code] += Math.max(0, Math.floor(Number(day.beden?.[code]) || 0));
    }
  }
  return totals;
}

/** Manuel modele yanlışlıkla yazılmış Takipsan meta/slot verisini temizler (yalnızca senkronlu günler) */
export async function cleanupManualModelTakipsanArtifacts(modelId) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid < 1) return { cleaned: 0, dates: [] };
  const { target, isTakipsanLinked } = await getProductModelPackagingInfo(mid);
  if (isTakipsanLinked) return { cleaned: 0, dates: [] };

  const syncedRows = await dbAll(
    `SELECT production_date AS productionDate FROM utu_paket_meta
     WHERE model_id = ? AND takipsan_synced_at IS NOT NULL AND TRIM(takipsan_synced_at) != ''`,
    [mid]
  );
  const dates = (syncedRows || [])
    .map((row) => String(row.productionDate || "").trim())
    .filter(Boolean)
    .sort();

  for (const d of dates) {
    await clearTakipsanGhostPaketlemeHourlySlots(d);
    if (target > 0) {
      await dbRun(`UPDATE utu_paket_meta SET packaging_target = ? WHERE production_date = ?`, [target, d]);
    }
  }
  return { cleaned: dates.length, dates };
}

export function getUtuPaketAnalytics(startDate, endDate, modelId = null) {
  const mid =
    modelId != null && Number.isFinite(Number(modelId)) && Number(modelId) > 0
      ? Number(modelId)
      : null;
  const slotSql = mid
    ? `SELECT s.production_date, s.stage, s.h0900, s.h1000, s.h1115, s.h1215, s.h1300, s.h1445, s.h1545, s.h1700, s.h1830, s.ek_sayim, s.ek_once
       FROM utu_paket_slots s
       INNER JOIN utu_paket_meta m ON m.production_date = s.production_date AND m.model_id = ?
       WHERE s.production_date BETWEEN ? AND ?
       ORDER BY s.production_date ASC, s.stage ASC`
    : `SELECT production_date, stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim, ek_once
       FROM utu_paket_slots
       WHERE production_date BETWEEN ? AND ?
       ORDER BY production_date ASC, stage ASC`;
  const slotParams = mid ? [mid, startDate, endDate] : [startDate, endDate];
  const bedenSql = mid
    ? `SELECT b.production_date, b.size_code, b.count
       FROM utu_paket_beden b
       INNER JOIN utu_paket_meta m ON m.production_date = b.production_date AND m.model_id = ?
       WHERE b.production_date BETWEEN ? AND ?
       ORDER BY b.production_date ASC, b.size_code ASC`
    : `SELECT production_date, size_code, count
       FROM utu_paket_beden
       WHERE production_date BETWEEN ? AND ?
       ORDER BY production_date ASC, size_code ASC`;
  const bedenParams = mid ? [mid, startDate, endDate] : [startDate, endDate];
  const metaSql = mid
    ? `SELECT production_date, takipsan_synced_at FROM utu_paket_meta
       WHERE model_id = ? AND production_date BETWEEN ? AND ?`
    : `SELECT production_date, takipsan_synced_at FROM utu_paket_meta
       WHERE production_date BETWEEN ? AND ?`;
  const metaParams = mid ? [mid, startDate, endDate] : [startDate, endDate];

  return new Promise((resolve, reject) => {
    db.all(slotSql, slotParams, (slotErr, slotRows) => {
      if (slotErr) return reject(slotErr);
      db.all(bedenSql, bedenParams, (bedenErr, bedenRows) => {
        if (bedenErr) return reject(bedenErr);
        db.all(metaSql, metaParams, (metaErr, metaRows) => {
          if (metaErr) return reject(metaErr);

        const metaByDate = new Map();
        for (const r of metaRows || []) {
          metaByDate.set(r.production_date, r.takipsan_synced_at || "");
        }

        const datesSet = new Set();
        for (const r of slotRows || []) datesSet.add(r.production_date);
        for (const r of bedenRows || []) datesSet.add(r.production_date);
        for (const r of metaRows || []) datesSet.add(r.production_date);
        const dates = [...datesSet].sort();

        const dailyMap = new Map();
        for (const d of dates) {
          dailyMap.set(d, {
            date: d,
            stages: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0])),
            beden: Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0])),
            pipelineMin: 0,
          });
        }

        for (const r of slotRows || []) {
          const day = dailyMap.get(r.production_date);
          if (!day) continue;
          day.stages[r.stage] = sumUtuPaketSlotRow(r);
        }

        for (const r of bedenRows || []) {
          const day = dailyMap.get(r.production_date);
          if (!day) continue;
          const code = String(r.size_code || "").trim();
          if (code) day.beden[code] = (day.beden[code] || 0) + (Number(r.count) || 0);
        }

        const daily = [];
        const periodTotals = Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0]));
        const bedenTotals = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));

        for (const d of dates) {
          const day = dailyMap.get(d);
          const stageVals = UTU_PAKET_STAGES.map((st) => day.stages[st] || 0);
          const nonZero = stageVals.filter((n) => n > 0);
          day.pipelineMin = nonZero.length ? Math.min(...nonZero) : 0;
          for (const st of UTU_PAKET_STAGES) {
            if (st !== "paketleme") {
              periodTotals[st] += day.stages[st] || 0;
            }
          }
          daily.push(day);
        }
        periodTotals.paketleme = computePaketlemePeriodTotal(dailyMap, dates, metaByDate);
        const ekOnceTotals = sumEkOnceByStage(slotRows);
        for (const st of UTU_PAKET_STAGES) {
          periodTotals[st] += ekOnceTotals[st] || 0;
        }
        Object.assign(bedenTotals, computeBedenPeriodTotals(dailyMap, dates));

        const daysWithData = daily.filter((day) =>
          UTU_PAKET_STAGES.some((st) => (day.stages[st] || 0) > 0)
        ).length;

        const avgDailyByStage = Object.fromEntries(
          UTU_PAKET_STAGES.map((st) => [
            st,
            daysWithData > 0 ? Math.round(periodTotals[st] / daysWithData) : 0,
          ])
        );

        const slotTotalsByStage = {};
        for (const st of UTU_PAKET_STAGES) {
          slotTotalsByStage[st] = Object.fromEntries(UTU_PAKET_SLOT_KEYS.map((k) => [k, 0]));
        }
        for (const r of slotRows || []) {
          const bucket = slotTotalsByStage[r.stage];
          if (!bucket) continue;
          for (const k of UTU_PAKET_SLOT_KEYS) {
            bucket[k] += Number(r[k]) || 0;
          }
        }

        resolve({
          startDate,
          endDate,
          daysWithData,
          periodTotals,
          bedenTotals,
          avgDailyByStage,
          daily,
          slotTotalsByStage,
        });
        });
      });
    });
  });
}

export function deleteUtuPaketDay(date) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run("BEGIN", (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(`DELETE FROM utu_paket_slots WHERE production_date = ?`, [date], (e1) => {
          if (e1) {
            db.run("ROLLBACK");
            return reject(e1);
          }
          db.run(`DELETE FROM utu_paket_beden WHERE production_date = ?`, [date], (e2) => {
            if (e2) {
              db.run("ROLLBACK");
              return reject(e2);
            }
            db.run(`DELETE FROM utu_paket_slot_beden WHERE production_date = ?`, [date], (e2b) => {
              if (e2b) {
                db.run("ROLLBACK");
                return reject(e2b);
              }
              db.run(`DELETE FROM utu_paket_meta WHERE production_date = ?`, [date], function (e3) {
                if (e3) {
                  db.run("ROLLBACK");
                  return reject(e3);
                }
                const deleted = this.changes;
                db.run("COMMIT", (commitErr) => {
                  if (commitErr) return reject(commitErr);
                  resolve({ deleted });
                });
              });
            });
          });
        });
      });
    });
  });
}

// ═══════════════════════════════════════════════════════════════
//  İKİNCİ MODEL ÜTÜ–PAKET (utu_paket_*_b)
// ═══════════════════════════════════════════════════════════════

export async function getUtuPaketSecondaryModelId(date) {
  const row = await dbGet(
    `SELECT secondary_model_id AS secondaryModelId FROM utu_paket_meta WHERE production_date = ?`,
    [String(date)]
  );
  if (!row?.secondaryModelId) return null;
  return Number(row.secondaryModelId);
}

export async function hasUtuPaketSecondaryData(date, modelId) {
  const d = String(date);
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) return false;

  const slotRows = await dbAll(
    `SELECT stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim, ek_once
     FROM utu_paket_slots_b WHERE production_date = ? AND model_id = ?`,
    [d, mid]
  );
  for (const r of slotRows || []) {
    if (sumUtuPaketSlotRow(r) > 0 || Math.max(0, Math.floor(Number(r.ek_once) || 0)) > 0) return true;
  }

  const bedenRows = await dbAll(
    `SELECT count FROM utu_paket_beden_b WHERE production_date = ? AND model_id = ? AND count > 0 LIMIT 1`,
    [d, mid]
  );
  return (bedenRows || []).length > 0;
}

export async function getUtuPaketSecondaryEkranMeta(date) {
  const d = String(date);
  const row = await dbGet(
    `SELECT secondary_model_id AS secondaryModelId, ekran5_show_primary AS ekran5ShowPrimary
     FROM utu_paket_meta WHERE production_date = ?`,
    [d]
  );
  const secondaryModelId =
    row?.secondaryModelId != null && Number.isFinite(Number(row.secondaryModelId))
      ? Number(row.secondaryModelId)
      : null;
  const ekran5ShowPrimary = row?.ekran5ShowPrimary == null || Number(row.ekran5ShowPrimary) !== 0;
  let secondaryHasData = false;
  let modelInfo = null;

  if (secondaryModelId) {
    secondaryHasData = await hasUtuPaketSecondaryData(d, secondaryModelId);
    const m = await dbGet(
      `SELECT id, model_code AS modelCode, product_name AS productName FROM product_models WHERE id = ?`,
      [secondaryModelId]
    );
    if (m) {
      modelInfo = {
        id: Number(m.id),
        modelCode: String(m.modelCode || ""),
        productName: String(m.productName || ""),
      };
    }
  }

  return { secondaryModelId, modelInfo, ekran5ShowPrimary, secondaryHasData };
}

export function setUtuPaketEkran5ShowPrimary(date, showPrimary) {
  const d = String(date);
  const v = showPrimary ? 1 : 0;
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO utu_paket_meta (production_date, packaging_target, ekran5_show_primary)
       VALUES (?, 0, ?)
       ON CONFLICT(production_date) DO UPDATE SET ekran5_show_primary = excluded.ekran5_show_primary`,
      [d, v],
      (err) => (err ? reject(err) : resolve({ ok: true, ekran5ShowPrimary: showPrimary }))
    );
  });
}

function deleteUtuPaketSecondaryData(date, modelId) {
  const d = String(date);
  const mid = Number(modelId);
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run("BEGIN", (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(`DELETE FROM utu_paket_slots_b WHERE production_date = ? AND model_id = ?`, [d, mid], (e1) => {
          if (e1) {
            db.run("ROLLBACK");
            return reject(e1);
          }
          db.run(`DELETE FROM utu_paket_beden_b WHERE production_date = ? AND model_id = ?`, [d, mid], (e2) => {
            if (e2) {
              db.run("ROLLBACK");
              return reject(e2);
            }
            db.run("COMMIT", (commitErr) => (commitErr ? reject(commitErr) : resolve(true)));
          });
        });
      });
    });
  });
}

export async function setUtuPaketSecondaryModelId(date, modelId) {
  const d = String(date);
  const mid = modelId != null && Number.isFinite(Number(modelId)) ? Number(modelId) : null;
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO utu_paket_meta (production_date, packaging_target, secondary_model_id)
       VALUES (?, 0, ?)
       ON CONFLICT(production_date) DO UPDATE SET
         secondary_model_id = excluded.secondary_model_id`,
      [d, mid],
      (err) => (err ? reject(err) : resolve({ ok: true, secondaryModelId: mid }))
    );
  });
}

async function getUtuPaketSecondaryFirstDataDate(modelId, endDate) {
  const mid = Number(modelId);
  const end = String(endDate);
  if (!Number.isFinite(mid) || mid <= 0) return null;
  const row = await dbGet(
    `SELECT MIN(production_date) AS firstDate FROM (
       SELECT production_date FROM utu_paket_slots_b
       WHERE model_id = ? AND production_date <= ?
       UNION
       SELECT production_date FROM utu_paket_beden_b
       WHERE model_id = ? AND production_date <= ?
     )`,
    [mid, end, mid, end]
  );
  return row?.firstDate ? String(row.firstDate) : null;
}

/** Ek model oturum başlangıcı: ayarlanmış ütü–paket tarihi veya ilk veri günü */
export async function resolveUtuPaketSecondarySessionStart(modelId, endDate) {
  const d = String(endDate);
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) return d;

  const modelRow = await dbGet(
    `SELECT utu_paket_session_start_date AS utuPaketSessionStartDate FROM product_models WHERE id = ?`,
    [mid]
  );
  const configured = modelRow?.utuPaketSessionStartDate
    ? String(modelRow.utuPaketSessionStartDate).trim()
    : null;
  const firstData = await getUtuPaketSecondaryFirstDataDate(mid, d);

  const candidates = [d];
  if (configured && configured <= d) candidates.push(configured);
  if (firstData && firstData <= d) candidates.push(firstData);
  return candidates.sort()[0];
}

async function resolveUtuPaketSecondaryPackagingTarget(modelId, date) {
  const d = String(date);
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) return 0;

  const todayRow = await dbGet(
    `SELECT packaging_target AS packagingTarget FROM utu_paket_b_model_meta WHERE production_date = ? AND model_id = ?`,
    [d, mid]
  );
  const todayTarget = todayRow?.packagingTarget;
  if (todayTarget != null && Number.isFinite(Number(todayTarget)) && Number(todayTarget) > 0) {
    return Math.max(0, Math.floor(Number(todayTarget)));
  }

  const sessionStart = await resolveUtuPaketSecondarySessionStart(mid, d);
  const sessionRow = await dbGet(
    `SELECT packaging_target AS packagingTarget FROM utu_paket_b_model_meta
     WHERE model_id = ? AND production_date BETWEEN ? AND ? AND packaging_target > 0
     ORDER BY production_date DESC LIMIT 1`,
    [mid, sessionStart, d]
  );
  if (sessionRow?.packagingTarget != null && Number(sessionRow.packagingTarget) > 0) {
    return Math.max(0, Math.floor(Number(sessionRow.packagingTarget)));
  }

  const metaRow = await dbGet(
    `SELECT secondary_model_id AS secondaryModelId, secondary_packaging_target AS secondaryPackagingTarget
     FROM utu_paket_meta WHERE production_date = ?`,
    [d]
  );
  const savedTarget = metaRow?.secondaryPackagingTarget;
  if (
    metaRow?.secondaryModelId != null &&
    Number(metaRow.secondaryModelId) === mid &&
    savedTarget != null &&
    Number.isFinite(Number(savedTarget)) &&
    Number(savedTarget) > 0
  ) {
    return Math.max(0, Math.floor(Number(savedTarget)));
  }

  const { target: modelDefault } = await getProductModelPackagingInfo(mid);
  return Math.max(0, Math.floor(Number(modelDefault) || 0));
}

export async function getUtuPaketSecondaryDay(date, modelId) {
  const d = String(date);
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) {
    return {
      date: d,
      modelId: mid,
      stages: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, Object.fromEntries(UTU_PAKET_SLOT_KEYS.map((k) => [k, 0]))])),
      stageEkSayim: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0])),
      stageEkOnce: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0])),
      beden: Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0])),
      packagingTarget: 0,
      sessionStartDate: d,
      utuPaketModel: null,
    };
  }

  const modelRow = await dbGet(
    `SELECT id AS modelId, product_name AS productName, model_code AS productModel FROM product_models WHERE id = ?`,
    [mid]
  );
  const utuPaketModel = modelRow
    ? {
        modelId: Number(modelRow.modelId),
        productName: String(modelRow.productName || ""),
        productModel: String(modelRow.productModel || ""),
      }
    : null;

  const slotRows = await dbAll(
    `SELECT stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim, ek_once
     FROM utu_paket_slots_b WHERE production_date = ? AND model_id = ?`,
    [d, mid]
  );
  const bedenRows = await dbAll(
    `SELECT size_code, count FROM utu_paket_beden_b WHERE production_date = ? AND model_id = ? ORDER BY size_code`,
    [d, mid]
  );

  const stages = {};
  const stageEkSayim = {};
  const stageEkOnce = {};
  for (const st of UTU_PAKET_STAGES) {
    const row = (slotRows || []).find((r) => r.stage === st);
    stages[st] = rowToUtuPaketSlots(row);
    stageEkSayim[st] = Number(row?.ek_sayim) || 0;
    stageEkOnce[st] = Number(row?.ek_once) || 0;
  }
  const beden = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));
  for (const r of bedenRows || []) {
    const code = String(r.size_code || "").trim();
    if (code) beden[code] = Number(r.count) || 0;
  }

  const sessionStartDate = await resolveUtuPaketSecondarySessionStart(mid, d);
  const packagingTarget = await resolveUtuPaketSecondaryPackagingTarget(mid, d);

  return {
    date: d,
    modelId: mid,
    utuPaketModel,
    stages,
    stageEkSayim,
    stageEkOnce,
    beden,
    packagingTarget: Math.max(0, Math.floor(Number(packagingTarget) || 0)),
    sessionStartDate,
    manualPackaging: true,
  };
}

export function saveUtuPaketSecondaryDay(date, modelId, payload) {
  const d = String(date);
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) {
    return Promise.reject(new Error("Geçersiz model"));
  }
  const stagesIn = payload?.stages && typeof payload.stages === "object" ? { ...payload.stages } : {};
  const bedenIn = payload?.beden && typeof payload.beden === "object" ? { ...payload.beden } : {};
  const z = (n) => Math.max(0, Math.floor(Number(n) || 0));
  const packagingTargetIn =
    payload?.packagingTarget !== undefined && payload?.packagingTarget !== null
      ? z(payload.packagingTarget)
      : null;

  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run("BEGIN", (beginErr) => {
        if (beginErr) return reject(beginErr);

        const stageEkSayimIn =
          payload?.stageEkSayim && typeof payload.stageEkSayim === "object"
            ? { ...payload.stageEkSayim }
            : null;
        const stageEkOnceIn =
          payload?.stageEkOnce && typeof payload.stageEkOnce === "object"
            ? { ...payload.stageEkOnce }
            : null;

        const slotStmt = db.prepare(
          `INSERT INTO utu_paket_slots_b (
            production_date, model_id, stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(production_date, model_id, stage) DO UPDATE SET
            h0900 = excluded.h0900,
            h1000 = excluded.h1000,
            h1115 = excluded.h1115,
            h1215 = excluded.h1215,
            h1300 = excluded.h1300,
            h1445 = excluded.h1445,
            h1545 = excluded.h1545,
            h1700 = excluded.h1700,
            h1830 = excluded.h1830,
            ek_sayim = excluded.ek_sayim`
        );

        for (const stage of UTU_PAKET_STAGES) {
          const slots = stagesIn[stage] || {};
          const vals = UTU_PAKET_SLOT_KEYS.map((k) => z(slots[k]));
          const ek = stageEkSayimIn && stage in stageEkSayimIn ? z(stageEkSayimIn[stage]) : 0;
          slotStmt.run([d, mid, stage, ...vals, ek]);
        }

        slotStmt.finalize((slotFinalErr) => {
          if (slotFinalErr) {
            db.run("ROLLBACK");
            return reject(slotFinalErr);
          }

          const writeEkOnce = (done) => {
            if (!stageEkOnceIn) {
              done();
              return;
            }
            let pending = 0;
            for (const stage of UTU_PAKET_STAGES) {
              if (!(stage in stageEkOnceIn)) continue;
              pending += 1;
              db.run(
                `UPDATE utu_paket_slots_b SET ek_once = ? WHERE production_date = ? AND model_id = ? AND stage = ?`,
                [z(stageEkOnceIn[stage]), d, mid, stage],
                (ekErr) => {
                  if (ekErr) {
                    db.run("ROLLBACK");
                    return reject(ekErr);
                  }
                  pending -= 1;
                  if (pending === 0) done();
                }
              );
            }
            if (pending === 0) done();
          };

          writeEkOnce(() => {
          db.run(`DELETE FROM utu_paket_beden_b WHERE production_date = ? AND model_id = ?`, [d, mid], (delErr) => {
            if (delErr) {
              db.run("ROLLBACK");
              return reject(delErr);
            }

            const bedenEntries = Object.entries(bedenIn).filter(([, v]) => z(v) > 0);
            const commitMeta = () => {
              const writeDayMeta = () => {
                const metaSql =
                  packagingTargetIn != null
                    ? `INSERT INTO utu_paket_meta (production_date, packaging_target, secondary_model_id, secondary_packaging_target)
                       VALUES (?, 0, ?, ?)
                       ON CONFLICT(production_date) DO UPDATE SET
                         secondary_model_id = COALESCE(excluded.secondary_model_id, utu_paket_meta.secondary_model_id),
                         secondary_packaging_target = excluded.secondary_packaging_target`
                    : `INSERT INTO utu_paket_meta (production_date, packaging_target, secondary_model_id)
                       VALUES (?, 0, ?)
                       ON CONFLICT(production_date) DO UPDATE SET
                         secondary_model_id = COALESCE(excluded.secondary_model_id, utu_paket_meta.secondary_model_id)`;
                const metaParams = packagingTargetIn != null ? [d, mid, packagingTargetIn] : [d, mid];
                db.run(metaSql, metaParams, (metaErr) => {
                  if (metaErr) {
                    db.run("ROLLBACK");
                    return reject(metaErr);
                  }
                  db.run("COMMIT", (commitErr) => (commitErr ? reject(commitErr) : resolve({ ok: true })));
                });
              };

              if (packagingTargetIn != null) {
                db.run(
                  `INSERT INTO utu_paket_b_model_meta (production_date, model_id, packaging_target)
                   VALUES (?, ?, ?)
                   ON CONFLICT(production_date, model_id) DO UPDATE SET packaging_target = excluded.packaging_target`,
                  [d, mid, packagingTargetIn],
                  (modelMetaErr) => {
                    if (modelMetaErr) {
                      db.run("ROLLBACK");
                      return reject(modelMetaErr);
                    }
                    writeDayMeta();
                  }
                );
              } else {
                writeDayMeta();
              }
            };

            if (bedenEntries.length === 0) {
              commitMeta();
              return;
            }

            const bedenStmt = db.prepare(
              `INSERT INTO utu_paket_beden_b (production_date, model_id, size_code, count) VALUES (?, ?, ?, ?)`
            );
            for (const [sizeCode, count] of bedenEntries) {
              const code = String(sizeCode).trim();
              if (!code) continue;
              bedenStmt.run([d, mid, code, z(count)]);
            }
            bedenStmt.finalize((bedenFinalErr) => {
              if (bedenFinalErr) {
                db.run("ROLLBACK");
                return reject(bedenFinalErr);
              }
              commitMeta();
            });
          });
          });
        });
      });
    });
  });
}

export function deleteUtuPaketSecondaryDay(date, modelId) {
  return deleteUtuPaketSecondaryData(String(date), Number(modelId));
}

export function getUtuPaketSecondaryAnalytics(startDate, endDate, modelId) {
  const mid = Number(modelId);
  if (!Number.isFinite(mid) || mid <= 0) {
    return Promise.resolve({
      startDate,
      endDate,
      daysWithData: 0,
      periodTotals: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0])),
      bedenTotals: Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0])),
      avgDailyByStage: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0])),
      daily: [],
      slotTotalsByStage: Object.fromEntries(
        UTU_PAKET_STAGES.map((st) => [st, Object.fromEntries(UTU_PAKET_SLOT_KEYS.map((k) => [k, 0]))])
      ),
    });
  }

  const slotSql = `SELECT production_date, stage, h0900, h1000, h1115, h1215, h1300, h1445, h1545, h1700, h1830, ek_sayim, ek_once
       FROM utu_paket_slots_b
       WHERE production_date BETWEEN ? AND ? AND model_id = ?
       ORDER BY production_date ASC, stage ASC`;
  const bedenSql = `SELECT production_date, size_code, count
       FROM utu_paket_beden_b
       WHERE production_date BETWEEN ? AND ? AND model_id = ?
       ORDER BY production_date ASC, size_code ASC`;

  return new Promise((resolve, reject) => {
    db.all(slotSql, [startDate, endDate, mid], (slotErr, slotRows) => {
      if (slotErr) return reject(slotErr);
      db.all(bedenSql, [startDate, endDate, mid], (bedenErr, bedenRows) => {
        if (bedenErr) return reject(bedenErr);

        const datesSet = new Set();
        for (const r of slotRows || []) datesSet.add(r.production_date);
        for (const r of bedenRows || []) datesSet.add(r.production_date);
        const dates = [...datesSet].sort();

        const dailyMap = new Map();
        for (const d of dates) {
          dailyMap.set(d, {
            date: d,
            stages: Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0])),
            beden: Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0])),
            pipelineMin: 0,
          });
        }

        for (const r of slotRows || []) {
          const day = dailyMap.get(r.production_date);
          if (!day) continue;
          day.stages[r.stage] = sumUtuPaketSlotRow(r);
        }

        for (const r of bedenRows || []) {
          const day = dailyMap.get(r.production_date);
          if (!day) continue;
          const code = String(r.size_code || "").trim();
          if (code) day.beden[code] = (day.beden[code] || 0) + (Number(r.count) || 0);
        }

        const daily = [];
        const periodTotals = Object.fromEntries(UTU_PAKET_STAGES.map((st) => [st, 0]));
        const bedenTotals = Object.fromEntries(UTU_PAKET_ALL_SIZE_CODES.map((c) => [c, 0]));

        for (const d of dates) {
          const day = dailyMap.get(d);
          const stageVals = UTU_PAKET_STAGES.map((st) => day.stages[st] || 0);
          const nonZero = stageVals.filter((n) => n > 0);
          day.pipelineMin = nonZero.length ? Math.min(...nonZero) : 0;
          for (const st of UTU_PAKET_STAGES) {
            periodTotals[st] += day.stages[st] || 0;
          }
          for (const code of UTU_PAKET_ALL_SIZE_CODES) {
            bedenTotals[code] += day.beden[code] || 0;
          }
          daily.push(day);
        }
        const ekOnceTotals = sumEkOnceByStage(slotRows);
        for (const st of UTU_PAKET_STAGES) {
          periodTotals[st] += ekOnceTotals[st] || 0;
        }

        const daysWithData = daily.filter((day) =>
          UTU_PAKET_STAGES.some((st) => (day.stages[st] || 0) > 0)
        ).length;

        const avgDailyByStage = Object.fromEntries(
          UTU_PAKET_STAGES.map((st) => [
            st,
            daysWithData > 0 ? Math.round(periodTotals[st] / daysWithData) : 0,
          ])
        );

        const slotTotalsByStage = {};
        for (const st of UTU_PAKET_STAGES) {
          slotTotalsByStage[st] = Object.fromEntries(UTU_PAKET_SLOT_KEYS.map((k) => [k, 0]));
        }
        for (const r of slotRows || []) {
          const bucket = slotTotalsByStage[r.stage];
          if (!bucket) continue;
          for (const k of UTU_PAKET_SLOT_KEYS) {
            bucket[k] += Number(r[k]) || 0;
          }
        }

        resolve({
          startDate,
          endDate,
          daysWithData,
          periodTotals,
          bedenTotals,
          avgDailyByStage,
          daily,
          slotTotalsByStage,
        });
      });
    });
  });
}

const VALID_SCREEN_IDS = new Set([
  "ekran1",
  "ekran1b",
  "ekran2",
  "ekran3",
  "ekran4",
  "ekran5",
]);

export const SCREEN_PRESENCE_DEFINITIONS = [
  { id: "ekran1", label: "Ekran 1 — Genel ilerleme", path: "/ekran1/icerik" },
  { id: "ekran1b", label: "Ekran 1B — 2. model", path: "/ekran1b/icerik" },
  { id: "ekran2", label: "Ekran 2 — Aşama analizi", path: "/ekran2/icerik" },
  { id: "ekran3", label: "Ekran 3 — Personel rotasyon", path: "/ekran3/icerik" },
  { id: "ekran4", label: "Ekran 4 — Fabrika özeti", path: "/ekran4/icerik" },
  { id: "ekran5", label: "Ekran 5 — Ütü paket", path: "/ekran5/icerik" },
];

function normalizeScreenId(screenId) {
  const id = String(screenId || "").trim().toLowerCase();
  return VALID_SCREEN_IDS.has(id) ? id : null;
}

function normalizeInstanceId(instanceId) {
  const id = String(instanceId || "").trim();
  if (!id || id.length > 80) return null;
  return id;
}

export function upsertScreenHeartbeat({ screenId, instanceId, userAgent = "" }) {
  const sid = normalizeScreenId(screenId);
  const iid = normalizeInstanceId(instanceId);
  if (!sid || !iid) {
    return Promise.reject(new Error("Geçersiz ekran veya oturum kimliği"));
  }
  const now = new Date().toISOString();
  const ua = String(userAgent || "").slice(0, 512);
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO screen_presence (screen_id, instance_id, opened_at, last_seen_at, user_agent)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(screen_id, instance_id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         user_agent = CASE WHEN excluded.user_agent != '' THEN excluded.user_agent ELSE screen_presence.user_agent END`,
      [sid, iid, now, now, ua],
      (err) => (err ? reject(err) : resolve({ screenId: sid, instanceId: iid, lastSeenAt: now }))
    );
  });
}

export function removeScreenPresence({ screenId, instanceId }) {
  const sid = normalizeScreenId(screenId);
  const iid = normalizeInstanceId(instanceId);
  if (!sid || !iid) {
    return Promise.reject(new Error("Geçersiz ekran veya oturum kimliği"));
  }
  return new Promise((resolve, reject) => {
    db.run(
      "DELETE FROM screen_presence WHERE screen_id = ? AND instance_id = ?",
      [sid, iid],
      (err) => (err ? reject(err) : resolve({ removed: true }))
    );
  });
}

export function getScreenPresenceStatus({ offlineAfterSec = 180 } = {}) {
  const thresholdMs = Math.max(15, Number(offlineAfterSec) || 60) * 1000;
  const now = Date.now();
  return new Promise((resolve, reject) => {
    db.all(
      "SELECT screen_id AS screenId, instance_id AS instanceId, opened_at AS openedAt, last_seen_at AS lastSeenAt, user_agent AS userAgent FROM screen_presence ORDER BY screen_id, last_seen_at DESC",
      [],
      (err, rows) => {
        if (err) return reject(err);
        const byScreen = new Map();
        for (const def of SCREEN_PRESENCE_DEFINITIONS) {
          byScreen.set(def.id, { ...def, online: false, lastSeenAt: null, openedAt: null, instances: [] });
        }
        for (const row of rows || []) {
          const lastSeenMs = Date.parse(String(row.lastSeenAt || ""));
          const online = Number.isFinite(lastSeenMs) && now - lastSeenMs <= thresholdMs;
          const inst = {
            instanceId: row.instanceId,
            openedAt: row.openedAt,
            lastSeenAt: row.lastSeenAt,
            userAgent: row.userAgent || "",
            online,
          };
          let entry = byScreen.get(row.screenId);
          if (!entry) {
            entry = {
              id: row.screenId,
              label: row.screenId,
              path: `/${row.screenId}/icerik`,
              online: false,
              lastSeenAt: null,
              openedAt: null,
              instances: [],
            };
            byScreen.set(row.screenId, entry);
          }
          entry.instances.push(inst);
          if (online) entry.online = true;
          if (!entry.lastSeenAt || String(row.lastSeenAt) > String(entry.lastSeenAt)) {
            entry.lastSeenAt = row.lastSeenAt;
          }
          if (!entry.openedAt || String(row.openedAt) < String(entry.openedAt)) {
            entry.openedAt = row.openedAt;
          }
        }
        resolve({
          offlineAfterSec: Math.round(thresholdMs / 1000),
          checkedAt: new Date().toISOString(),
          screens: SCREEN_PRESENCE_DEFINITIONS.map(
            (def) =>
              byScreen.get(def.id) ?? {
                ...def,
                online: false,
                lastSeenAt: null,
                openedAt: null,
                instances: [],
              }
          ),
        });
      }
    );
  });
}

function densitySummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by || "",
    brand: row.brand || "",
    style: row.style || "",
    article: row.article || "",
    poNumber: row.po_number || "",
    boxType: row.box_type || "",
    fileName: row.file_name || "",
  };
}

function parseDensityJson(raw, fallback) {
  try {
    const v = JSON.parse(raw || "");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    /* ignore */
  }
  return fallback;
}

export function listDensityReports() {
  return dbAll(
    `SELECT id, created_at, updated_at, created_by, brand, style, article, po_number, box_type, file_name
     FROM density_reports ORDER BY datetime(updated_at) DESC, id DESC LIMIT 200`
  ).then((rows) => rows.map(densitySummary));
}

export function getDensityReport(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return Promise.resolve(null);
  return dbGet(`SELECT * FROM density_reports WHERE id = ?`, [n]).then((row) => {
    if (!row) return null;
    return {
      ...densitySummary(row),
      payload: parseDensityJson(row.payload, {}),
      photos: parseDensityJson(row.photos, {}),
    };
  });
}

export function createDensityReport({ createdBy, brand, style, article, poNumber, boxType, fileName, payload, photos }) {
  const now = utcNowSqlite();
  const payloadJson = JSON.stringify(payload ?? {});
  const photosJson = JSON.stringify(photos ?? {});
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO density_reports
        (created_at, updated_at, created_by, brand, style, article, po_number, box_type, file_name, payload, photos)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        now,
        now,
        String(createdBy || "").slice(0, 80),
        String(brand || "").slice(0, 80),
        String(style || "").slice(0, 20),
        String(article || "").slice(0, 20),
        String(poNumber || "").slice(0, 40),
        String(boxType || "").slice(0, 80),
        String(fileName || "").slice(0, 180),
        payloadJson,
        photosJson,
      ],
      function onIns(err) {
        if (err) return reject(err);
        resolve(getDensityReport(this.lastID));
      }
    );
  });
}

export function updateDensityReport(id, { brand, style, article, poNumber, boxType, fileName, payload, photos }) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return Promise.resolve(null);
  const now = utcNowSqlite();
  return dbRun(
    `UPDATE density_reports
     SET updated_at = ?, brand = ?, style = ?, article = ?, po_number = ?, box_type = ?, file_name = ?, payload = ?, photos = ?
     WHERE id = ?`,
    [
      now,
      String(brand || "").slice(0, 80),
      String(style || "").slice(0, 20),
      String(article || "").slice(0, 20),
      String(poNumber || "").slice(0, 40),
      String(boxType || "").slice(0, 80),
      String(fileName || "").slice(0, 180),
      JSON.stringify(payload ?? {}),
      JSON.stringify(photos ?? {}),
      n,
    ]
  ).then((changes) => (changes ? getDensityReport(n) : null));
}

export function deleteDensityReport(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return Promise.resolve(false);
  return dbRun(`DELETE FROM density_reports WHERE id = ?`, [n]).then((changes) => changes > 0);
}
