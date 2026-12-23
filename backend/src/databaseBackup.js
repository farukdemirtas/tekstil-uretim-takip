import fs from "fs";
import path from "path";
import db, { getDbPath, getDbDataDir } from "./db.js";
import { getAppKv, setAppKv } from "./queries.js";

const KV_LAST_BACKUP = "db_last_backup_download";
const KV_LAST_RESTORE = "db_last_restore";
const KV_BACKUP_HISTORY = "db_backup_history";
const BACKUP_HISTORY_LIMIT = 3;

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function dbExec(sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (err) => (err ? reject(err) : resolve()));
  });
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value)) return `X'${value.toString("hex")}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

function parseHistoryEvent(raw) {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== "object" || !o.at) return null;
    return {
      at: String(o.at),
      by: o.by != null ? String(o.by) : "",
      bytes: o.bytes != null ? Number(o.bytes) : undefined,
      tableCount: o.tableCount != null ? Number(o.tableCount) : undefined,
    };
  } catch {
    return null;
  }
}

function parseHistoryList(raw) {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(parseHistoryEvent).filter(Boolean);
  } catch {
    return [];
  }
}

export async function recordDatabaseBackupDownload({ username, bytes }) {
  const event = {
    at: new Date().toISOString(),
    by: String(username || "").trim() || "?",
    bytes: Math.max(0, Math.floor(Number(bytes) || 0)),
  };
  await setAppKv(KV_LAST_BACKUP, JSON.stringify(event));

  const existingRaw = await getAppKv(KV_BACKUP_HISTORY);
  const history = parseHistoryList(existingRaw);
  history.unshift(event);
  await setAppKv(KV_BACKUP_HISTORY, JSON.stringify(history.slice(0, BACKUP_HISTORY_LIMIT)));

  return event;
}

export async function recordDatabaseRestore({ username, tableCount, bytes }) {
  const event = {
    at: new Date().toISOString(),
    by: String(username || "").trim() || "?",
    tableCount: Math.max(0, Math.floor(Number(tableCount) || 0)),
    bytes: Math.max(0, Math.floor(Number(bytes) || 0)),
  };
  await setAppKv(KV_LAST_RESTORE, JSON.stringify(event));
  return event;
}

/** Mevcut SQLite veritabanını SQL dump olarak döndürür */
export async function exportDatabaseSql() {
  await dbRun("PRAGMA wal_checkpoint(FULL)").catch(() => {});

  const stamp = new Date().toISOString();
  const parts = [
    "-- Tekstil üretim takip — SQLite yedek",
    `-- Oluşturulma: ${stamp}`,
    "PRAGMA foreign_keys=OFF;",
    "BEGIN TRANSACTION;",
  ];

  const tables = await dbAll(
    `SELECT name, sql FROM sqlite_master
     WHERE type='table' AND name NOT LIKE 'sqlite_%'
     ORDER BY name`
  );

  for (const { name, sql: createSql } of tables) {
    if (!createSql) continue;
    parts.push(`${createSql};`);
    const rows = await dbAll(`SELECT * FROM ${quoteIdent(name)}`);
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]).map((c) => quoteIdent(c)).join(", ");
    for (const row of rows) {
      const vals = Object.values(row).map(sqlLiteral).join(", ");
      parts.push(`INSERT INTO ${quoteIdent(name)} (${cols}) VALUES (${vals});`);
    }
  }

  parts.push("COMMIT;");
  parts.push("PRAGMA foreign_keys=ON;");
  return parts.join("\n");
}

/** SQL dump ile veritabanını sıfırdan yükler (mevcut tablolar silinir) */
export async function restoreDatabaseFromSql(dumpSql) {
  const text = String(dumpSql || "").trim();
  if (!text) throw new Error("Yedek dosyası boş");
  if (text.length > 150 * 1024 * 1024) {
    throw new Error("Yedek dosyası çok büyük (en fazla 150 MB)");
  }
  if (!/CREATE\s+TABLE/i.test(text)) {
    throw new Error("Geçersiz SQL yedek dosyası (CREATE TABLE bulunamadı)");
  }

  await dbRun("PRAGMA foreign_keys=OFF");

  const tables = await dbAll(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`
  );
  for (const { name } of tables) {
    await dbRun(`DROP TABLE IF EXISTS ${quoteIdent(name)}`);
  }

  await dbExec(text);
  await dbRun("PRAGMA foreign_keys=ON");

  const tableCount = (
    await dbAll(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
  )[0]?.c;

  return { ok: true, tableCount: Number(tableCount) || 0 };
}

const WEEKLY_BACKUP_KEEP = 2;
const WEEKLY_FILE_RE = /^haftalik-\d{4}-\d{2}-\d{2}\.sql$/;

export function weeklyBackupDir() {
  return path.join(getDbDataDir(), "weekly-backups");
}

export function listWeeklyBackups() {
  const dir = weeklyBackupDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => WEEKLY_FILE_RE.test(name))
    .map((fileName) => {
      const full = path.join(dir, fileName);
      const stat = fs.statSync(full);
      return {
        fileName,
        sundayIso: fileName.slice("haftalik-".length, "haftalik-".length + 10),
        bytes: stat.size,
        at: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.sundayIso.localeCompare(a.sundayIso));
}

export function weeklyBackupPath(fileName) {
  const name = String(fileName || "");
  if (!WEEKLY_FILE_RE.test(name)) return null;
  return path.join(weeklyBackupDir(), name);
}

/** Yeni haftalık yedeği yazar; ikiden fazla dosya kalırsa en eskisini siler. */
export async function saveWeeklyBackup(sundayIso) {
  const day = String(sundayIso || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Geçersiz yedek tarihi");
  const dir = weeklyBackupDir();
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `haftalik-${day}.sql`;
  const full = path.join(dir, fileName);
  const sql = await exportDatabaseSql();
  fs.writeFileSync(full, sql, "utf8");

  const kept = listWeeklyBackups();
  const removed = [];
  while (kept.length > WEEKLY_BACKUP_KEEP) {
    const oldest = kept.pop();
    if (!oldest) break;
    const oldPath = weeklyBackupPath(oldest.fileName);
    if (oldPath && fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    removed.push(oldest.fileName);
  }

  return {
    fileName,
    sundayIso: day,
    bytes: Buffer.byteLength(sql, "utf8"),
    removed,
    kept: listWeeklyBackups(),
  };
}

export async function getDatabaseInfo() {
  const dbPath = getDbPath();
  let sizeBytes = 0;
  let modifiedAt = null;
  try {
    const stat = fs.statSync(dbPath);
    sizeBytes = stat.size;
    modifiedAt = stat.mtime.toISOString();
  } catch {
    /* yeni kurulum */
  }

  const row = (
    await dbAll(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
  )[0];

  const [backupRaw, restoreRaw, backupHistoryRaw] = await Promise.all([
    getAppKv(KV_LAST_BACKUP),
    getAppKv(KV_LAST_RESTORE),
    getAppKv(KV_BACKUP_HISTORY),
  ]);

  return {
    fileName: dbPath.split(/[/\\]/).pop() || "production.db",
    sizeBytes,
    modifiedAt,
    tableCount: Number(row?.c) || 0,
    lastBackupDownload: parseHistoryEvent(backupRaw),
    lastRestore: parseHistoryEvent(restoreRaw),
    backupHistory: parseHistoryList(backupHistoryRaw),
    weeklyBackups: listWeeklyBackups(),
  };
}
