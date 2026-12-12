// ---- BOT DE WHATSAPP (HT Premoldeados) ----
// Webhook de WhatsApp Cloud API (Meta). Responde preguntas sobre ventas/obras
// leyendo los datos de la app (/api/data). Uso interno (dueños).
//
// Variables de entorno a configurar en Vercel:
//   WHATSAPP_TOKEN         -> token permanente de la app de Meta
//   WHATSAPP_PHONE_ID      -> Phone Number ID del número del bot
//   WHATSAPP_VERIFY_TOKEN  -> palabra secreta para verificar el webhook (ej: ht-verify-2026)
//   WSP_ALLOWED            -> números autorizados, separados por coma (ej: 549113..., 549114...)

const DATA_URL = 'https://ht-premoldeados.vercel.app/api/data';
const GRAPH = 'https://graph.facebook.com/v21.0';

// Dueños autorizados: se cargan desde la variable de entorno WSP_DUENOS (privada en Vercel)
// para NO exponer números/nombres en el repo público.
// Formato: "1100000001:NombreA,1100000002:NombreB"
// Clave = últimos 10 dígitos del número (área + número, sin país ni el 9).
function cargarDuenos() {
  const map = {};
  (process.env.WSP_DUENOS || '').split(',').forEach(function (par) {
    const i = par.indexOf(':'); if (i < 0) return;
    const num = par.slice(0, i).replace(/\D/g, '').slice(-10);
    const nom = par.slice(i + 1).trim();
    if (num && nom) map[num] = nom;
  });
  return map;
}
function duenoDe(numero) { const k = String(numero || '').replace(/\D/g, '').slice(-10); return cargarDuenos()[k] || null; }
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];

function parseFecha(f) { if (!f) return null; const p = String(f).split('-'); if (p.length < 3) return null; return new Date(+p[0], +p[1] - 1, +p[2]); }
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function fmt(n) { return '$' + Math.round(n || 0).toLocaleString('es-AR'); }
function fechaCorta(f) { const d = parseFecha(f); return d ? (d.getDate() + '/' + (d.getMonth() + 1)) : f; }

async function getData() {
  const r = await fetch(DATA_URL, { cache: 'no-store' });
  if (!r.ok) throw new Error('No se pudo leer /api/data');
  return r.json();
}

// Arma la respuesta en texto según lo que pregunta el usuario.
async function responder(texto, nombre) {
  const t = (texto || '').toLowerCase().trim();
  const hola = nombre ? ('Hola ' + nombre + '! ') : '';

  // Saludo / presentación
  if (/^(hola|buenas|buen dia|buen día|buenos dias|buenos días|hey|holis|que tal|qué tal)\b/.test(t) || t === '') {
    return hola + 'Soy el asistente de HT Premoldeados. Preguntame:\n' +
      '• *obras de hoy / de mañana*\n• *obras pendientes* / *obras de la semana*\n• *repasos de hoy* (se hacen 1 día antes de la obra)\n• *metros del mes*\n• *cuánto se facturó este mes*\n• *ranking de vendedores*';
  }

  const d = await getData();
  const ventas = Array.isArray(d.ventas) ? ventas_validas(d.ventas) : [];
  const hoy = new Date();
  const mesActual = hoy.getMonth(), anioActual = hoy.getFullYear();

  const esMes = (v) => { const f = parseFecha(v.fechaVenta || v.fecha); return f && f.getMonth() === mesActual && f.getFullYear() === anioActual; };
  const totalObraDe = (v) => (+v.totalObra || (+v.metros || 0) * (+v.precio || 0) || 0);

  // --- REPASOS (se hacen UN DÍA ANTES de la obra) ---
  if (/repas/.test(t)) {
    // El repaso que se hace el día X corresponde a la obra del día X+1.
    let base = new Date(hoy), etiqueta = 'hoy';
    if (/(mañana|manana)/.test(t)) { base.setDate(base.getDate() + 1); etiqueta = 'mañana'; }
    else if (/pasado/.test(t)) { base.setDate(base.getDate() + 2); etiqueta = 'pasado mañana'; }
    const obraDia = new Date(base); obraDia.setDate(obraDia.getDate() + 1);
    const fechaObra = obraDia.getDate() + '/' + (obraDia.getMonth() + 1);
    const vs = ventas.filter(v => (v.fecha || '') === ymd(obraDia));
    if (!vs.length) return 'No tenés repasos para hacer ' + etiqueta + ' (no hay obras agendadas para el ' + fechaObra + ').';
    let out = '*Repasos para hacer ' + etiqueta + '* (obras del ' + fechaObra + ') — ' + vs.length + ':\n';
    vs.forEach((v, i) => {
      out += (i + 1) + ') ' + (v.cliente || 'Sin nombre') + ' — ' + (v.localidad || 's/localidad') +
        ' · ' + (v.metros || '?') + 'm' + (v.altura ? ' a ' + v.altura : '') +
        (v.vendedor ? ' · ' + v.vendedor : '') + '\n';
    });
    out += '\n⚠️ Recordá: el repaso se hace el día *antes* de la obra.';
    return out.trim();
  }

  // --- OBRAS DE MAÑANA / HOY / un día ---
  if (/\bobras?\b/.test(t) && /(mañana|manana)/.test(t)) {
    const man = new Date(hoy); man.setDate(man.getDate() + 1);
    return obrasDelDia(ventas, ymd(man), 'mañana ' + man.getDate() + '/' + (man.getMonth() + 1));
  }
  if (/\bobras?\b/.test(t) && /\bhoy\b/.test(t)) {
    return obrasDelDia(ventas, ymd(hoy), 'hoy ' + hoy.getDate() + '/' + (hoy.getMonth() + 1));
  }

  // --- OBRAS PENDIENTES / PRÓXIMAS / DE LA SEMANA ---
  if (/\bobras?\b/.test(t) && /(pendient|proxim|próxim|que vien|siguiente|semana|agenda|vienen|adelante)/.test(t)) {
    const h0 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    const hasta = new Date(h0); hasta.setDate(hasta.getDate() + 7);
    const semana = /semana/.test(t);
    const vs = ventas.filter(v => { const f = parseFecha(v.fecha); return f && f >= h0 && (!semana || f <= hasta); })
      .sort((a, b) => parseFecha(a.fecha) - parseFecha(b.fecha));
    if (!vs.length) return semana ? 'No hay obras agendadas para los próximos 7 días.' : 'No hay obras pendientes agendadas.';
    const titulo = semana ? '*Obras de los próximos 7 días*' : '*Obras pendientes*';
    let out = titulo + ' (' + vs.length + '):\n';
    vs.forEach((v, i) => {
      out += (i + 1) + ') ' + fechaCorta(v.fecha) + ' — ' + (v.cliente || 'Sin nombre') + ' · ' + (v.localidad || 's/localidad') +
        ' · ' + (v.metros || '?') + 'm' + (v.vendedor ? ' · ' + v.vendedor : '') + '\n';
    });
    return out.trim();
  }

  // --- METROS VENDIDOS DEL MES ---
  if (/(metros|mts)/.test(t)) {
    const vs = ventas.filter(esMes);
    const metros = vs.reduce((s, v) => s + (+v.metros || 0), 0);
    return 'Metros vendidos en ' + MESES[mesActual] + ': *' + metros.toFixed(1) + ' m* (' + vs.length + ' obras).';
  }

  // --- FACTURADO / VENDIDO DEL MES ---
  if (/(factur|vend|total|plata|pesos)/.test(t)) {
    const vs = ventas.filter(esMes);
    const total = vs.reduce((s, v) => s + totalObraDe(v), 0);
    const metros = vs.reduce((s, v) => s + (+v.metros || 0), 0);
    return 'En ' + MESES[mesActual] + ': *' + fmt(total) + '* en ' + vs.length + ' obras (' + metros.toFixed(1) + ' m).';
  }

  // --- RANKING DE VENDEDORES ---
  if (/(ranking|vendedor|mejor)/.test(t)) {
    const vs = ventas.filter(esMes);
    const porVend = {};
    vs.forEach(v => { const n = v.vendedor || 'Sin asignar'; porVend[n] = porVend[n] || { total: 0, metros: 0 }; porVend[n].total += totalObraDe(v); porVend[n].metros += (+v.metros || 0); });
    const arr = Object.entries(porVend).sort((a, b) => b[1].total - a[1].total).slice(0, 8);
    if (!arr.length) return 'Todavía no hay ventas este mes.';
    let out = '*Ranking ' + MESES[mesActual] + ':*\n';
    arr.forEach((e, i) => { out += (i + 1) + ') ' + e[0] + ' — ' + fmt(e[1].total) + ' (' + e[1].metros.toFixed(1) + ' m)\n'; });
    return out.trim();
  }

  // --- AYUDA ---
  return hola + 'No te entendí 🤔. Podés preguntarme:\n' +
    '• *obras de hoy / de mañana*\n' +
    '• *obras pendientes* / *obras de la semana*\n' +
    '• *repasos de hoy* (1 día antes de la obra)\n' +
    '• *metros del mes*\n' +
    '• *cuánto se facturó este mes*\n' +
    '• *ranking de vendedores*';
}

function ventas_validas(v) { return v.filter(x => x && typeof x === 'object'); }

function obrasDelDia(ventas, fechaStr, etiqueta) {
  const vs = ventas.filter(v => (v.fecha || '') === fechaStr);
  if (!vs.length) return 'No hay obras agendadas para ' + etiqueta + '.';
  let out = '*Obras de ' + etiqueta + '* (' + vs.length + '):\n';
  vs.forEach((v, i) => {
    out += (i + 1) + ') ' + (v.cliente || 'Sin nombre') + ' — ' + (v.localidad || 's/localidad') +
      ' · ' + (v.metros || '?') + 'm a ' + (v.altura || '') +
      (v.vendedor ? ' · ' + v.vendedor : '') + '\n';
  });
  return out.trim();
}

async function enviar(to, body) {
  const TOKEN = process.env.WHATSAPP_TOKEN, PHONE_ID = process.env.WHATSAPP_PHONE_ID;
  if (!TOKEN || !PHONE_ID) { console.error('Faltan WHATSAPP_TOKEN / WHATSAPP_PHONE_ID'); return; }
  try {
    const r = await fetch(GRAPH + '/' + PHONE_ID + '/messages', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, text: { body: body.slice(0, 4000) } })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) console.error('WSP send FAIL a ' + to + ' -> ' + r.status + ' ' + JSON.stringify(j));
    else console.log('WSP send OK a ' + to + ' id=' + (j.messages && j.messages[0] && j.messages[0].id));
  } catch (e) { console.error('Error enviando WhatsApp (fetch):', e.message); }
}

module.exports = async function handler(req, res) {
  // 1) Verificación del webhook (Meta hace un GET)
  if (req.method === 'GET') {
    const q = req.query || {};
    const VERIFY = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    const recibido = (q['hub.verify_token'] || '').trim();
    // 'ht-verify-2026' siempre válido (evita depender de que la env var esté bien tipeada).
    if (q['hub.mode'] === 'subscribe' && (recibido === 'ht-verify-2026' || (VERIFY && recibido === VERIFY))) {
      return res.status(200).send(q['hub.challenge']);
    }
    return res.status(403).send('forbidden');
  }

  // 2) Mensaje entrante (POST)
  // IMPORTANTE: hacemos el trabajo (responder + enviar) ANTES de devolver el 200,
  // porque Vercel congela la función apenas respondés y cancelaría el envío.
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const value = body?.entry?.[0]?.changes?.[0]?.value;
      const msg = value?.messages?.[0];
      if (msg && msg.type === 'text') {
        const from = msg.from;
        const texto = msg.text.body;
        const nombre = duenoDe(from);
        console.log('WSP IN from=' + from + ' nombre=' + nombre + ' texto=' + texto);
        if (!nombre) {
          await enviar(from, 'Este asistente es de uso interno de HT Premoldeados y tu número no está autorizado.');
        } else {
          const texto_resp = await responder(texto, nombre);
          await enviar(from, texto_resp);
        }
      }
    } catch (e) {
      console.error('Error webhook WhatsApp:', e.message);
    }
    return res.status(200).json({ ok: true });
  }

  res.status(405).send('method not allowed');
};
