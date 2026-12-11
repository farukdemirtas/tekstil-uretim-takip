/** Bölüm kodu (SAG_ON vb.); ayarlardan yönetilir */
export type Team = string;

export type Worker = {
  id: number;
  name: string;
  team: Team;
  process: string;
  created_at?: string;
  /** Pasif (listeden düşmüş); analiz listesi gibi uçlarda dönebilir */
  deleted_at?: string | null;
};

export type ProductionRow = {
  workerId: number;
  name: string;
  team: Team;
  process: string;
  /** Eski düzen (21.04.2026 öncesi) — 10:00 / 13:00 / 16:00 / 18:30 */
  t1000: number;
  t1300: number;
  t1600: number;
  t1830: number;
  /** Yeni düzen (21.04.2026 ve sonrası) — dokuz saat dilimi */
  h0900: number;
  h1000: number;
  h1115: number;
  h1215: number;
  h1300: number;
  h1445: number;
  h1545: number;
  h1700: number;
  h1830: number;
  /** Mesai dışı tek adet. Normal saatlerden bağımsız; yalnızca Ekran 1 genel ilerleme ve Günlük Özet. */
  ekSayim: number;
  /** Ek giriş panelindeki saat dilimleri. Normal saat kutularıyla aynı kayda yazılmaz. */
  ekT1000?: number;
  ekT1300?: number;
  ekT1600?: number;
  ekT1830?: number;
  ekH0900?: number;
  ekH1000?: number;
  ekH1115?: number;
  ekH1215?: number;
  ekH1300?: number;
  ekH1445?: number;
  ekH1545?: number;
  ekH1700?: number;
  ekH1830?: number;
  /** Bu takvim günü sahada yok (satır soluk; üretim hücreleri kapalı) */
  absentForDay?: boolean;
  /** Personele özel not / açıklama (gün bazlı) */
  note?: string;
};


export type TopWorkerAnalytics = {
  workerId: number;
  name: string;
  team: string;
  process: string;
  activeDays: number;
  totalProduction: number;
};

export type DailyTrendPoint = {
  productionDate: string;
  totalProduction: number;
};

export type WorkerDailyAnalytics = {
  productionDate: string;
  workerId: number;
  name: string;
  team: string;
  process: string;
  production: number;
};

/** Kişi bazlı analiz: günlük satır + dört saat dilimi (aynı isimde birden fazla worker kaydı olabilir) */
export type WorkerProductionDayDetail = {
  workerId?: number;
  productionDate: string;
  name: string;
  team: string;
  process: string;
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
  /** O günkü ana ürün modeli (daily_product_meta) */
  productName?: string;
  productModel?: string;
  /** Personele özel not / açıklama (gün bazlı) */
  note?: string;
};

export type HourFilter = "" | "t1000" | "t1300" | "t1600" | "t1830";

/** Sunucu ile aynı anahtarlar (JWT ve PATCH) */
export type AppPermissions = {
  /** Ana sayfa — personel ekleme ve günlük üretim/adet veri girişi */
  anaSayfaVeriGirisi: boolean;
  analysis: boolean;
  karsilastirma: boolean;
  ayarlar: boolean;
  hedefTakip: boolean;
  ekran1: boolean;
  ekran2: boolean;
  ekran3: boolean;
  /** Fabrika TV özeti — günlük toplamlar, bölüm, üretken personel */
  ekran4: boolean;
  /** Ütü–paket hattı TV görünümü */
  ekran5: boolean;
  loglar: boolean;
  topluListeKaldir: boolean;
  /** Excel’den yapıştırma ile toplu üretim kaydı */
  topluEkle: boolean;
  /** Tamir orani ekranina erisim ve tamir verisi girisi */
  tamirOrani: boolean;
  /** Proses bazlı dk/saatlik/günlük adet hesaplama sayfası */
  veriSayfasi: boolean;
  /** Proses kontrol sayfası — numune hata takibi */
  prosesKontrol: boolean;
  /** Ara kontrol sayfası — hat içi (in-line) uygunsuzluk raporu */
  araKontrol: boolean;
  /** Hata rapor ve analiz sayfası */
  hataRapor: boolean;
  /** İş Hesaplama sayfası (darboğaz modeli) */
  isBitirmeHesaplama: boolean;
  /** Ürün modeli analizi — iş günü, genel tamamlanan ve proses üretim özeti */
  modelAnalizi: boolean;
  /** Ütü–paket hattı: optik, ütü, paketleme (ana üretimden ayrı) */
  utuPaket: boolean;
  /** Dikim — Tela makinesi bakım formu (günlük/aylık bakım takibi) */
  telaBakim: boolean;
  /** Dikim — Tela makinesi ısı çubuğu kontrolü */
  isiCubuguKontrolu: boolean;
  /** Density Report — kutu/beden şablon Excel formu */
  density: boolean;
  /** Girişte koyu tema; açık mod için false (yöneticilerde API’de false döner) */
  defaultDarkMode: boolean;
};

export type User = {
  id: number;
  username: string;
  role: string;
  created_at?: string;
  permissions?: AppPermissions;
};
