"use client";

import { FormEvent, useEffect, useState } from "react";
import {
  addWorkerName,
  deleteWorkerName,
  getWorkerNames,
  setAuthToken,
  syncCurrentPersonnelList,
  updateWorkerName,
} from "@/lib/api";
import { loadXlsx } from "@/lib/xlsxLazy";
import { parsePersonnelNamesFromRows } from "@/lib/personnelListExcel";

type WorkerName = { id: number; name: string };

export default function PersonnelNamesSection() {
  const [list, setList] = useState<WorkerName[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editVal, setEditVal] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [excelMsg, setExcelMsg] = useState("");
  const [excelBusy, setExcelBusy] = useState(false);

  useEffect(() => {
    const token = window.localStorage.getItem("auth_token");
    if (!token) return;
    setAuthToken(token);
    void load();
  }, []);

  async function load() {
    setLoading(true);
    try {
      setList(await getWorkerNames());
    } finally {
      setLoading(false);
    }
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const trimmed = newName.trim().toUpperCase();
    if (!trimmed) {
      setAddError("İsim boş olamaz.");
      return;
    }
    setAddError("");
    setAddBusy(true);
    try {
      await addWorkerName(trimmed);
      setNewName("");
      await load();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Eklenemedi.");
    } finally {
      setAddBusy(false);
    }
  }

  function startEdit(w: WorkerName) {
    setEditId(w.id);
    setEditVal(w.name);
  }

  async function saveEdit() {
    if (!editId || !editVal.trim()) return;
    setEditBusy(true);
    try {
      await updateWorkerName(editId, editVal.trim().toUpperCase());
      setEditId(null);
      await load();
    } finally {
      setEditBusy(false);
    }
  }

  async function handleDelete(w: WorkerName) {
    if (!window.confirm(`"${w.name}" ismi silinsin mi?`)) return;
    await deleteWorkerName(w.id);
    await load();
  }

  async function onExcelFile(f: File) {
    setExcelMsg("");
    setExcelBusy(true);
    try {
      const buf = await f.arrayBuffer();
      const XLSX = await loadXlsx();
      const wb = XLSX.read(buf, { type: "array", cellDates: false });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      if (!sheet) {
        setExcelMsg("Sayfa bulunamadı.");
        return;
      }
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" }) as unknown[][];
      if (!rows.length) {
        setExcelMsg("Boş dosya.");
        return;
      }
      const names = parsePersonnelNamesFromRows(rows);
      if (names.length === 0) {
        setExcelMsg(
          "Geçerli satır yok. Yeşil İmaj: A=sıra, B=ad, C=soyad. Dar tablo: A–B ad/soyad. Başlık satırı varsa otomatik atlanır."
        );
        return;
      }

      // Önce önizleme (dryRun) al: ekleme/çıkarma/pasife-alma etkisini kullanıcıya göster.
      const preview = await syncCurrentPersonnelList(names, { dryRun: true });
      const lines: string[] = [
        `Yüklenen listede ${preview.currentListCount} kişi var.`,
        `Eklenecek yeni isim: ${preview.added.length}`,
        `İsim havuzundan çıkarılacak (artık listede yok): ${preview.removedFromPool.length}`,
        `Aktif çalışan listelerinden pasife alınacak: ${preview.deactivatedWorkers.length}`,
      ];
      if (preview.deactivatedWorkers.length > 0) {
        const sample = preview.deactivatedWorkers.slice(0, 15).map((w) => `• ${w.name} (${w.team} / ${w.process})`);
        lines.push("", "Pasife alınacaklardan örnek:", ...sample);
        if (preview.deactivatedWorkers.length > sample.length) {
          lines.push(`… ve ${preview.deactivatedWorkers.length - sample.length} kişi daha.`);
        }
      }
      lines.push(
        "",
        "Not: Pasife alınan kişiler silinmez; geçmiş üretim kayıtları ve model/kişi bazlı analizlerde görünmeye devam eder. Sadece yeni veri girişi ve aktif seçim listelerinden kaldırılırlar."
      );
      const confirmed = window.confirm(
        `Bu dosyayı GÜNCEL personel listesi olarak kaydetmek istediğinize emin misiniz?\n\n${lines.join("\n")}`
      );
      if (!confirmed) {
        setExcelMsg("İşlem iptal edildi.");
        return;
      }

      const res = await syncCurrentPersonnelList(names, { dryRun: false });
      setExcelMsg(
        `Güncellendi — eklenen: ${res.added.length} · havuzdan çıkarılan: ${res.removedFromPool.length} · pasife alınan: ${res.deactivatedWorkers.length}`
      );
      await load();
    } catch (e) {
      setExcelMsg(e instanceof Error ? e.message : "Excel okunamadı.");
    } finally {
      setExcelBusy(false);
    }
  }

  const filtered = list.filter((w) =>
    !search || w.name.toLocaleLowerCase("tr").includes(search.toLocaleLowerCase("tr"))
  );

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Ana ekrandaki <strong>Çalışan Ekle</strong> formu bu listeden beslenir. İsimleri büyük harfle saklarız. Burada bir
        ismi güncellediğinizde aynı isme sahip tüm çalışan kayıtları (veri girişi listeleri, üretim ve TV ekranlarındaki
        isimler) birlikte güncellenir. Toplu Excel: doğum günleri ile aynı Yeşil İmaj formatı — <strong>A</strong> sıra,{" "}
        <strong>B</strong> ad, <strong>C</strong> soyad.
      </p>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">
          Toplu Excel — Güncel Personel Listesi
        </h2>
        <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
          Yüklediğiniz dosya <strong>en güncel/aktif personel listesi</strong> kabul edilir: listede olmayan yeni isimler
          eklenir, listede artık bulunmayanlar isim havuzundan çıkarılır ve aktif çalışan listelerinden (üretim/kontrol
          ekranlarındaki seçim listeleri) pasife alınır. Pasife alınan kişiler <strong>silinmez</strong> — geçmiş üretim
          kayıtları ile model ve kişi bazlı analizlerde görünmeye devam eder. Onaylamadan önce ne değişeceği özetlenir.
        </p>
        <label className="flex cursor-pointer flex-col gap-2 sm:flex-row sm:items-center">
          <span className="rounded-md border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-700 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100">
            {excelBusy ? "İşleniyor…" : ".xlsx / .xls seç"}
          </span>
          <input
            type="file"
            accept=".xlsx,.xls"
            className="sr-only"
            disabled={excelBusy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void onExcelFile(file);
            }}
          />
        </label>
        {excelMsg && <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">{excelMsg}</p>}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <h2 className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-200">Yeni isim ekle</h2>
        <form onSubmit={(e) => void handleAdd(e)} className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Ad Soyad..."
            className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm uppercase outline-none focus:border-blue-500 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={addBusy}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {addBusy ? "Ekleniyor..." : "Ekle"}
          </button>
        </form>
        {addError && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{addError}</p>}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="flex flex-col gap-2 border-b border-slate-200 p-4 sm:flex-row sm:items-center dark:border-slate-700">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="İsme göre ara..."
            className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100"
          />
          <span className="shrink-0 text-sm text-slate-500 dark:text-slate-400">
            {filtered.length} / {list.length} isim
          </span>
        </div>

        {loading ? (
          <div className="p-6 text-center text-sm text-slate-500">Yükleniyor...</div>
        ) : filtered.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            {list.length === 0 ? "Henüz isim eklenmemiş." : "Arama sonucu bulunamadı."}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-700">
            {filtered.map((w, idx) => (
              <li key={w.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                <span className="w-7 shrink-0 text-right text-xs text-slate-400">{idx + 1}</span>
                {editId === w.id ? (
                  <input
                    autoFocus
                    value={editVal}
                    onChange={(e) => setEditVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void saveEdit();
                      if (e.key === "Escape") setEditId(null);
                    }}
                    className="min-w-0 flex-1 rounded border border-blue-400 px-2 py-1 text-sm uppercase outline-none dark:border-blue-500 dark:bg-slate-700 dark:text-slate-100"
                  />
                ) : (
                  <span className="min-w-0 flex-1 text-sm font-medium">{w.name}</span>
                )}
                <div className="ml-auto flex shrink-0 gap-1">
                  {editId === w.id ? (
                    <>
                      <button
                        onClick={() => void saveEdit()}
                        disabled={editBusy}
                        className="rounded border border-emerald-400 px-2 py-1 text-xs text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 dark:border-emerald-600 dark:text-emerald-300"
                      >
                        Kaydet
                      </button>
                      <button
                        onClick={() => setEditId(null)}
                        disabled={editBusy}
                        className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-400"
                      >
                        İptal
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => startEdit(w)}
                        className="rounded border border-blue-300 px-2 py-1 text-xs text-blue-700 hover:bg-blue-50 dark:border-blue-600 dark:text-blue-300 dark:hover:bg-blue-900/20"
                      >
                        Düzenle
                      </button>
                      <button
                        onClick={() => void handleDelete(w)}
                        className="rounded border border-red-300 px-2 py-1 text-xs text-red-700 hover:bg-red-50 dark:border-red-700/60 dark:text-red-300 dark:hover:bg-red-900/20"
                      >
                        Sil
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
