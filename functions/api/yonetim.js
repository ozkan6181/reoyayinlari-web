// Başvuru yönetim API'si. Cloudflare ortam değişkeni YONETIM_SIFRE ile korunur.
import { tabloHazirla } from './basvuru.js';

const yanit = (veri, durum = 200) =>
  new Response(JSON.stringify(veri), { status: durum, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });

async function esit(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let f = 0; for (let i = 0; i < u.length; i++) f |= u[i] ^ v[i];
  return f === 0;
}

async function yetkili(request, env) {
  const s = request.headers.get('X-Yonetim-Sifre') || '';
  if (!env.YONETIM_SIFRE || env.YONETIM_SIFRE.length < 10 || !s) return false;
  const ok = await esit(s, env.YONETIM_SIFRE);
  if (!ok) await new Promise(r => setTimeout(r, 1500)); // deneme-yanılmayı yavaşlat
  return ok;
}

const DURUMLAR = ['Yeni', 'İnceleniyor', 'Görüşüldü', 'Onaylandı', 'Reddedildi', 'İptal'];

export async function onRequest({ request, env }) {
  if (!env.DB) return yanit({ ok: false, hata: 'Veritabanı bağlı değil' }, 503);
  if (!(await yetkili(request, env))) return yanit({ ok: false, hata: 'Şifre hatalı' }, 401);
  await tabloHazirla(env.DB);

  if (request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM basvurular ORDER BY id DESC LIMIT 2000').all();
    return yanit({ ok: true, durumlar: DURUMLAR, kayitlar: results.map(r => ({ ...r, veriler: JSON.parse(r.veriler || '{}') })) });
  }
  if (request.method === 'POST') {
    let g; try { g = await request.json(); } catch { return yanit({ ok: false, hata: 'Geçersiz istek' }, 400); }
    const id = Number(g.id);
    if (!id) return yanit({ ok: false, hata: 'Kayıt seçilmedi' }, 400);
    if (g.islem === 'guncelle') {
      if (g.durum && !DURUMLAR.includes(g.durum)) return yanit({ ok: false, hata: 'Geçersiz durum' }, 400);
      await env.DB.prepare('UPDATE basvurular SET durum = COALESCE(?, durum), notlar = COALESCE(?, notlar) WHERE id = ?')
        .bind(g.durum ?? null, g.notlar != null ? String(g.notlar).slice(0, 2000) : null, id).run();
      return yanit({ ok: true });
    }
    if (g.islem === 'ileti_ret') {
      await env.DB.prepare("UPDATE basvurular SET ileti_onay = 0, notlar = COALESCE(notlar,'') || ? WHERE id = ?")
        .bind(`\n[${new Date().toISOString().slice(0, 10)}] Ticari ileti onayı geri alındı.`, id).run();
      return yanit({ ok: true });
    }
    if (g.islem === 'sil') {
      await env.DB.prepare('DELETE FROM basvurular WHERE id = ?').bind(id).run();
      return yanit({ ok: true });
    }
    return yanit({ ok: false, hata: 'Bilinmeyen işlem' }, 400);
  }
  return yanit({ ok: false, hata: 'Desteklenmeyen istek' }, 405);
}
