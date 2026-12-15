// api/recordatorio.js — Recordatorio automático a los vendedores para que pasen
// los REPASOS de las obras de MAÑANA en el grupo de WhatsApp.
// Lo dispara un cron de Vercel (ver vercel.json) a las 9, 10 y 11 hs de Argentina.
//
// Variables de entorno (en Vercel, privadas):
//   WHATSAPP_TOKEN, WHATSAPP_PHONE_ID  -> credenciales del bot (ya usadas por whatsapp.js)
//   WSP_VENDEDORES  -> números de los vendedores. Formato: "549113...:Carolina,549114...:Ivan"
//   WSP_TPL_REPASO  -> (opcional) nombre de una plantilla aprobada en Meta para mandar fuera
//                      de la ventana de 24 hs. Si no está, manda texto normal (solo llega si el
//                      vendedor le escribió al bot en las últimas 24 hs).
//   WSP_TPL_LANG    -> (opcional) idioma de la plantilla (por defecto 'es_AR', si no 'es').
//   CRON_SECRET     -> (opcional) si está, exige el header Authorization: Bearer <secret>.

const DATA_URL = 'https://ht-premoldeados.vercel.app/api/data';
const GRAPH = 'https://graph.facebook.com/v21.0';

function parseFecha(f) { if (!f) return null; const p = String(f).split('-'); if (p.length < 3) return null; return new Date(+p[0], +p[1] - 1, +p[2]); }
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function norm(s) { return (s || '').toString().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ñ/g, 'n').trim(); }

// Lista de vendedores con su número: [{num, nom}]
function cargarVendedores() {
  return (process.env.WSP_VENDEDORES || '').split(',').map(function (par) {
    const i = par.indexOf(':'); if (i < 0) return null;
    const num = par.slice(0, i).replace(/\D/g, '');
    const nom = par.slice(i + 1).trim();
    return (num && nom) ? { num: num, nom: nom } : null;
  }).filter(Boolean);
}
// Busca el número del vendedor de una obra (match flexible por nombre)
function numeroDe(nombreObra, lista) {
  const n = norm(nombreObra);
  for (const v of lista) {
    const vn = norm(v.nom);
    if (n && vn && (n.indexOf(vn) !== -1 || vn.indexOf(n.split(' ')[0]) !== -1 || n.split(' ')[0] === vn)) return v.num;
  }
  return null;
}

async function enviarTexto(to, body) {
  const TOKEN = process.env.WHATSAPP_TOKEN, PHONE_ID = process.env.WHATSAPP_PHONE_ID;
  const payload = { messaging_product: 'whatsapp', to: to, text: { body: body.slice(0, 4000) } };
  return fetch(GRAPH + '/' + PHONE_ID + '/messages', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).then(r => r.json().then(j => ({ ok: r.ok, j })));
}
async function enviarPlantilla(to, tpl, lang) {
  const TOKEN = process.env.WHATSAPP_TOKEN, PHONE_ID = process.env.WHATSAPP_PHONE_ID;
  const payload = { messaging_product: 'whatsapp', to: to, type: 'template', template: { name: tpl, language: { code: lang } } };
  return fetch(GRAPH + '/' + PHONE_ID + '/messages', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).then(r => r.json().then(j => ({ ok: r.ok, j })));
}

module.exports = async function handler(req, res) {
  // Seguridad opcional: si hay CRON_SECRET, exigirlo
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = (req.headers['authorization'] || '');
    if (auth !== 'Bearer ' + secret) return res.status(401).json({ ok: false, error: 'no autorizado' });
  }
  const TOKEN = process.env.WHATSAPP_TOKEN, PHONE_ID = process.env.WHATSAPP_PHONE_ID;
  if (!TOKEN || !PHONE_ID) return res.status(200).json({ ok: false, error: 'Falta WHATSAPP_TOKEN / WHATSAPP_PHONE_ID' });

  try {
    const data = await (await fetch(DATA_URL, { cache: 'no-store' })).json();
    const ventas = data.ventas || [];
    const hoy = new Date(Date.now() - 3 * 60 * 60 * 1000); // Argentina UTC-3
    const man = new Date(hoy); man.setDate(man.getDate() + 1);
    const ms = ymd(man);

    // Obras de mañana, agrupadas por vendedor
    const obrasMan = ventas.filter(v => (v.fecha || '') === ms);
    const porVend = {};
    obrasMan.forEach(v => { const n = (v.vendedor || '').trim(); if (!n) return; porVend[n] = (porVend[n] || 0) + 1; });

    if (!Object.keys(porVend).length) return res.status(200).json({ ok: true, enviados: 0, nota: 'No hay obras para mañana.' });

    const lista = cargarVendedores();
    const tpl = process.env.WSP_TPL_REPASO;
    const lang = process.env.WSP_TPL_LANG || 'es_AR';
    const result = [];

    for (const nombre in porVend) {
      const to = numeroDe(nombre, lista);
      if (!to) { result.push({ vendedor: nombre, estado: 'sin número' }); continue; }
      const cant = porVend[nombre];
      let r;
      if (tpl) {
        r = await enviarPlantilla(to, tpl, lang);
        if (!r.ok) { // si la plantilla falla, intentar texto (por si está en ventana de 24 hs)
          r = await enviarTexto(to, '🔔 Buen día! Tenés ' + cant + ' obra' + (cant > 1 ? 's' : '') + ' para mañana. Acordate de pasar el/los *repaso' + (cant > 1 ? 's' : '') + '* en el grupo de WhatsApp. 💪');
        }
      } else {
        r = await enviarTexto(to, '🔔 Buen día! Tenés ' + cant + ' obra' + (cant > 1 ? 's' : '') + ' para mañana. Acordate de pasar el/los *repaso' + (cant > 1 ? 's' : '') + '* en el grupo de WhatsApp. 💪');
      }
      result.push({ vendedor: nombre, obras: cant, enviado: r.ok, error: r.ok ? undefined : (r.j && r.j.error && r.j.error.message) });
    }

    const enviados = result.filter(x => x.enviado).length;
    return res.status(200).json({ ok: true, fecha_manana: ms, enviados: enviados, detalle: result });
  } catch (e) {
    return res.status(200).json({ ok: false, error: e.message });
  }
};
