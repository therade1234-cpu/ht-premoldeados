// api/asistente.js — Asistente con IA (Claude) para el panel de HT Premoldeados.
// Requiere la variable de entorno ANTHROPIC_API_KEY en Vercel (NO va en el código).
// Si falta la clave responde { configured:false } y el panel sigue con el asistente por reglas.

const DATA_URL = 'https://ht-premoldeados.vercel.app/api/data';
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.ASIS_MODEL || 'claude-opus-5-5';

function parseFecha(s) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return new Date(y, +m[2] - 1, +m[1]); }
  const d = new Date(s); return isNaN(d) ? null : d;
}
function totalDe(v) { return (+v.totalObra || (+v.metros || 0) * (+v.precio || 0) || 0); }
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

// Arma un resumen compacto del negocio para darle contexto a la IA.
function armarContexto(data) {
  const ventas = data.ventas || [];
  const movs = data.movimientos || [];
  const hoy = new Date(Date.now() - 3 * 60 * 60 * 1000); // Argentina UTC-3
  const hs = ymd(hoy);

  // Ventas compactas (campos clave) — orden por fecha
  const ventasC = ventas.map(v => ({
    fecha: v.fecha || '', fventa: v.fechaVenta || '', vend: v.vendedor || '',
    cli: v.cliente || '', loc: v.localidad || '', mts: +v.metros || 0,
    alt: v.altura || '', dis: v.diseno || '', total: Math.round(totalDe(v)),
    sena: +v.sena || 0, resta: +v.resta || 0
  }));

  // Ranking histórico por vendedor
  const porVend = {};
  ventas.forEach(v => { const n = v.vendedor || 'Sin asignar'; porVend[n] = porVend[n] || { total: 0, mts: 0, obras: 0 }; porVend[n].total += totalDe(v); porVend[n].mts += (+v.metros || 0); porVend[n].obras++; });

  // Movimientos agregados por mes + categoría (para no mandar 1000+ filas)
  const movAgg = {};
  movs.forEach(m => { const d = parseFecha(m.fecha); if (!d) return; const k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '|' + (m.cat || 'otro') + '|' + (m.tipo || ''); movAgg[k] = (movAgg[k] || 0) + (+m.monto || 0); });

  // Deuda a proveedores
  const compras = data.comprasProv || [];
  const deudaProv = compras.reduce((s, c) => s + ((+c.monto || 0) - (+c.pagado || 0)), 0);

  return {
    hoy: hs,
    hoy_texto: hoy.getDate() + ' de ' + MESES[hoy.getMonth()] + ' de ' + hoy.getFullYear(),
    total_ventas: ventas.length,
    ventas: ventasC,
    ranking_historico: porVend,
    movimientos_por_mes_cat: movAgg,
    comisiones: data.comisiones || [],
    deuda_proveedores: Math.round(deudaProv),
    vendedores: (data.vendedores || []).map(v => v.nombre)
  };
}

const SYSTEM = `Sos el asistente virtual de "HT Premoldeados", una empresa argentina que fabrica e instala cercos premoldeados de hormigón. Hablás en español rioplatense, claro y directo, como un buen empleado administrativo. Respondés CORTO y al grano, sin vueltas.

Te paso los datos reales del negocio en JSON. Usalos para responder con números exactos. Hacé las cuentas vos (sumas, promedios, rankings, comparaciones). Si te preguntan por un período (un mes, "este año", "histórico/desde el inicio"), filtrá por la fecha correspondiente.

Reglas del negocio importantes:
- El "repaso" de una obra se hace 1 día ANTES de la instalación. Si preguntan "repasos de hoy", son las obras de mañana.
- Comisiones de vendedores por total vendido en el mes: desde $12M = 2%, $17M = 3%, $22M = 4%, $27M = 5%, $32M o más = 6%. Debajo de $12M no comisiona.
- Materiales por obra: paneles = redondeo hacia arriba de (metros ÷ 2); pilares = paneles + 1. Altura define placas por panel: 1,60m→4, 2,00m→5, 2,40m→6, 2,80m→7.
- "total" de cada venta ya está calculado en los datos (en pesos argentinos).

Formato: usá <b>negrita</b> para los números importantes y saltos de línea <br> para listas. Montos en pesos argentinos con separador de miles (ej: $1.234.567). Si un dato no está en el JSON, decilo con honestidad en vez de inventar. No inventes vendedores, clientes ni cifras.`;

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(200).json({ configured: !!API_KEY });
  if (!API_KEY) return res.status(200).json({ configured: false });

  try {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};
    const pregunta = (body.pregunta || '').toString().slice(0, 1000).trim();
    if (!pregunta) return res.status(200).json({ ok: false, error: 'Falta la pregunta.' });
    const historial = Array.isArray(body.historial) ? body.historial.slice(-6) : [];

    const dataRes = await fetch(DATA_URL, { cache: 'no-store' });
    const data = await dataRes.json();
    const ctx = armarContexto(data);

    const messages = [];
    historial.forEach(h => {
      if (h && (h.role === 'user' || h.role === 'assistant') && h.content) {
        messages.push({ role: h.role, content: String(h.content).slice(0, 2000) });
      }
    });
    messages.push({
      role: 'user',
      content: 'DATOS DEL NEGOCIO (JSON):\n' + JSON.stringify(ctx) + '\n\nPREGUNTA DEL USUARIO:\n' + pregunta
    });

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1024,
        output_config: { effort: 'low' },
        system: SYSTEM,
        messages
      })
    });
    const j = await r.json();
    if (j.error) return res.status(200).json({ ok: false, error: j.error.message || 'Error de la IA' });
    const txt = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    if (!txt) return res.status(200).json({ ok: false, error: 'La IA no devolvió respuesta.' });
    return res.status(200).json({ ok: true, respuesta: txt });
  } catch (e) {
    return res.status(200).json({ ok: false, error: e.message });
  }
};
