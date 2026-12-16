// Bayilik ve kurumsal başvuru formlarını alır, Cloudflare D1 veritabanına (bağlantı adı: DB) kaydeder.

const ALANLAR = {
  bayilik: {
    zorunlu: ['firma_unvani', 'isletme_turu', 'faaliyet_yili', 'vergi_dairesi', 'vergi_no', 'yetkili_ad', 'telefon', 'eposta', 'il', 'ilce', 'adres', 'satis_kanali', 'donem_adet'],
    serbest: ['mersis_no', 'web', 'yetkili_gorev', 'bolge', 'ilgi', 'calisilan_yayinevleri', 'nereden', 'mesaj'],
  },
  kurumsal: {
    zorunlu: ['talep_turu', 'kurum_adi', 'kurum_turu', 'il', 'ilce', 'yetkili_ad', 'telefon', 'eposta'],
    serbest: ['vergi_no', 'yetkili_gorev', 'kitaplar', 'adet', 'teslim_tarihi', 'teslim_adresi', 'mesaj'],
  },
};
const KANALLAR = ['E-posta', 'SMS', 'Telefon araması'];

const yanit = (veri, durum = 200) =>
  new Response(JSON.stringify(veri), { status: durum, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

function temizle(v) {
  if (Array.isArray(v)) return v.map(temizle).filter(Boolean).slice(0, 20);
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 1500);
}

function vknGecerli(v) {
  if (!/^\d{10,11}$/.test(v)) return false;
  const a = v.split('').map(Number);
  if (v.length === 11) {
    if (a[0] === 0) return false;
    const s1 = ((a[0] + a[2] + a[4] + a[6] + a[8]) * 7 - (a[1] + a[3] + a[5] + a[7])) % 10;
    const s2 = a.slice(0, 10).reduce((x, y) => x + y, 0) % 10;
    return ((s1 + 10) % 10) === a[9] && s2 === a[10];
  }
  let t = 0;
  for (let i = 0; i < 9; i++) {
    const x = (a[i] + 9 - i) % 10;
    let y = (x * 2 ** (9 - i)) % 9;
    if (x !== 0 && y === 0) y = 9;
    t += y;
  }
  return (10 - (t % 10)) % 10 === a[9];
}

export async function tabloHazirla(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS basvurular (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    no TEXT UNIQUE,
    tur TEXT NOT NULL,
    tarih TEXT NOT NULL,
    veriler TEXT NOT NULL,
    aydinlatma_surum TEXT,
    ileti_onay INTEGER DEFAULT 0,
    ileti_kanallar TEXT,
    ileti_surum TEXT,
    ip TEXT,
    tarayici TEXT,
    durum TEXT DEFAULT 'Yeni',
    notlar TEXT
  )`).run();
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return yanit({ ok: false, hata: 'Sunucu yapılandırması eksik (veritabanı bağlı değil)' }, 503);
  if ((request.headers.get('content-length') | 0) > 20000) return yanit({ ok: false, hata: 'Form çok büyük' }, 413);

  let g;
  try { g = await request.json(); } catch { return yanit({ ok: false, hata: 'Geçersiz istek' }, 400); }

  // Basit bot korumaları: gizli alan dolu ya da form çok hızlı gönderildiyse sessizce kabul edip kaydetme.
  if (g.web_adresi_2 || (Number(g._sure) || 0) < 4) return yanit({ ok: true, no: 'R-' + Date.now().toString(36).toUpperCase() });

  const tur = g.tur;
  const tanim = ALANLAR[tur];
  if (!tanim) return yanit({ ok: false, hata: 'Geçersiz form türü' }, 400);
  if (g.aydinlatma_okundu !== '1') return yanit({ ok: false, hata: 'Aydınlatma metni onay kutusu işaretlenmedi' }, 400);

  const veri = {};
  for (const k of [...tanim.zorunlu, ...tanim.serbest]) {
    const v = temizle(g[k]);
    if (tanim.zorunlu.includes(k) && (!v || (Array.isArray(v) && !v.length))) return yanit({ ok: false, hata: 'Eksik alan: ' + k }, 400);
    if (v && (!Array.isArray(v) || v.length)) veri[k] = v;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(veri.eposta)) return yanit({ ok: false, hata: 'E-posta geçersiz' }, 400);
  if (String(veri.telefon).replace(/\D/g, '').length < 10) return yanit({ ok: false, hata: 'Telefon geçersiz' }, 400);
  if (veri.vergi_no && !vknGecerli(veri.vergi_no)) return yanit({ ok: false, hata: 'Vergi kimlik numarası geçersiz' }, 400);

  const iletiOnay = g.ileti_onay === '1';
  const kanallar = iletiOnay ? [].concat(g.ileti_kanal || []).filter(k => KANALLAR.includes(k)) : [];
  if (iletiOnay && !kanallar.length) return yanit({ ok: false, hata: 'Ticari ileti için kanal seçilmedi' }, 400);

  const simdi = new Date();
  const no = (tur === 'bayilik' ? 'B' : 'K') + simdi.toISOString().slice(2, 10).replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();

  try {
    await tabloHazirla(env.DB);
    await env.DB.prepare(`INSERT INTO basvurular (no, tur, tarih, veriler, aydinlatma_surum, ileti_onay, ileti_kanallar, ileti_surum, ip, tarayici)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      no, tur, simdi.toISOString(), JSON.stringify(veri), temizle(g.aydinlatma_surum),
      iletiOnay ? 1 : 0, kanallar.join(', '), iletiOnay ? temizle(g.ileti_surum) : null,
      request.headers.get('CF-Connecting-IP') || '', temizle(request.headers.get('User-Agent')).slice(0, 300)
    ).run();
  } catch (e) {
    return yanit({ ok: false, hata: 'Kayıt yapılamadı' }, 500);
  }
  return yanit({ ok: true, no });
}

export const onRequest = () => yanit({ ok: false, hata: 'Yalnızca POST' }, 405);
