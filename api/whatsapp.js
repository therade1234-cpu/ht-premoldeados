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

// Comisión por tramos de facturación (regla HT)
function comTasa(total) {
  if (total >= 32000000) return 6;
  if (total >= 27000000) return 5;
  if (total >= 22000000) return 4;
  if (total >= 17000000) return 3;
  if (total >= 12000000) return 2;
  return 0;
}
// Vendedores de comisiones
// alias = cómo aparece el vendedor escrito en las ventas (variantes)
const COM_VEND = [
  { k: 'carolina', n: 'Carolina', alias: ['carolina', 'caro'] },
  { k: 'ivan', n: 'Iván', alias: ['ivan', 'ivi'] },
  { k: 'carla', n: 'Carla', alias: ['carla'] },
  { k: 'karen', n: 'Karen', alias: ['karen'] },
  { k: 'luciana', n: 'Luciana', alias: ['luciana', 'lu'] },
];
function vendedorEnTexto(t) {
  const tt = t.replace(/á/g, 'a').replace(/í/g, 'i');
  for (const v of COM_VEND) { for (const a of v.alias) { if (new RegExp('\\b' + a + '\\b').test(tt)) return v; } }
  return null;
}
// ¿la venta pertenece a este vendedor? (según cómo esté escrito el nombre)
function ventaEsDe(v, vend) { const n = (v.vendedor || '').toLowerCase(); return vend.alias.some(a => n.indexOf(a) !== -1); }
// Cálculo de materiales de una obra (igual que el dashboard)
function calcMaterialesVenta(v) {
  const metros = +v.metros || 0;
  const alturaStr = v.altura || '2,00 m';
  const diseno = v.diseno || 'Sin diseño';
  const gorros = (v.gorros || 'Sin gorros').toLowerCase();
  const placasReja = parseInt(v.placasReja) || 0;
  const altMap = { '1,60 m': { ppp: 4, pilar: '2,80' }, '2,00 m': { ppp: 5, pilar: '2,80' }, '2,40 m': { ppp: 6, pilar: '3,40' }, '2,80 m': { ppp: 7, pilar: '4,00' } };
  const cfg = altMap[alturaStr] || { ppp: 5, pilar: '2,80' };
  const paneles = Math.ceil(metros / 2);
  const pilaresQty = paneles + 1;
  const placasTotales = paneles * cfg.ppp;
  let terminales = 0, placasComunes = placasTotales;
  if (diseno.trim().toLowerCase() === 'similar ladrillo') { terminales = paneles; placasComunes = placasTotales - terminales; }
  let gorritos = 0;
  if (gorros.includes('completo')) gorritos = pilaresQty;
  else if (gorros.includes('intercalado')) gorritos = Math.ceil(pilaresQty / 2);
  return { metros, paneles, pilaresQty, pilarTipo: cfg.pilar, placasComunes, terminales, placasTotales, placasReja, gorritos, diseno };
}

// Período que menciona el texto -> {m, y, label}; por defecto el mes actual
function periodoDe(t, hoy) {
  for (let i = 0; i < MESES.length; i++) { if (t.indexOf(MESES[i]) !== -1) { let y = hoy.getFullYear(); if (i > hoy.getMonth()) y--; return { m: i, y: y, label: MESES[i] }; } }
  return { m: hoy.getMonth(), y: hoy.getFullYear(), label: MESES[hoy.getMonth()] };
}

async function getData() {
  const r = await fetch(DATA_URL, { cache: 'no-store' });
  if (!r.ok) throw new Error('No se pudo leer /api/data');
  return r.json();
}

// Arma la respuesta en texto según lo que pregunta el usuario.
// Normaliza el texto: minúsculas, saca acentos y ñ->n, y unifica sinónimos/typos
// comunes para que el bot "entienda" aunque escriban informal o con errores.
function normaliza(s) {
  let t = (s || '').toLowerCase().trim();
  t = t.normalize('NFD').replace(/[̀-ͯ]/g, ''); // saca tildes
  t = t.replace(/ñ/g, 'n');
  // sinónimos -> palabra canónica que entienden los filtros
  t = t.replace(/\btrabajos?\b|\binstalacion(es)?\b|\bcolocacion(es)?\b/g, 'obras');
  t = t.replace(/\bchequeos?\b|\brevisi(on|ones)\b/g, 'repaso');
  t = t.replace(/\bmanana\b/g, 'manana');
  t = t.replace(/\bpasado manana\b/g, 'pasado');
  t = t.replace(/\bfacturacion\b|\bfacturo\b|\bingreso(s)?\b|\brecaud\w*/g, 'facturado');
  t = t.replace(/\bse vendio\b|\bventa(s)?\b/g, 'vendido');
  t = t.replace(/\bcomisiones?\b|\bcomisi\w*/g, 'comision');
  t = t.replace(/\bpublicidad\w*|\bmkt\b|\bpropaganda\b|\banuncios?\b/g, 'publicidad');
  t = t.replace(/\bdiseno(s)?\b|\bmodelo(s)?\b/g, 'diseno');
  t = t.replace(/\blocalidad(es)?\b|\bpueblo(s)?\b|\bciudad(es)?\b|\bzona(s)?\b/g, 'localidad');
  return t.replace(/\s+/g, ' ').trim();
}

async function responder(texto, nombre) {
  const t = normaliza(texto);
  const hola = nombre ? ('Hola ' + nombre + '! ') : '';

  // Saludo / presentación
  if (/^(hola|buenas|buen dia|buenos dias|hey|holis|que tal|como va|buenas tardes|buenas noches)\b/.test(t) || t === '' || /^(menu|ayuda|help|opciones|que puedo preguntar|que sabes)/.test(t)) {
    return hola + 'Soy el asistente de HT Premoldeados. Preguntame lo que quieras, por ejemplo:\n' +
      '• *obras de hoy / de mañana*\n• *obras pendientes* / *obras de la semana*\n• *repasos de hoy* (se hacen 1 día antes de la obra)\n• *materiales de la semana próxima* (placas, pilares, gorritos)\n• *metros del mes* / *cuánto se facturó*\n• *comisión de Carla* / *comisiones del mes*\n• *cuánto vendió Iván*\n• *diseño más vendido* / *localidad más vendida*\n• *gasto en publicidad*\n• *ranking de vendedores* / *ranking histórico*\n\nPodés nombrar un mes (ej: _facturado en noviembre_).';
  }

  const d = await getData();
  const ventas = Array.isArray(d.ventas) ? ventas_validas(d.ventas) : [];
  const movimientos = Array.isArray(d.movimientos) ? d.movimientos.filter(x => x && typeof x === 'object') : [];
  const comisiones = Array.isArray(d.comisiones) ? d.comisiones.filter(x => x && typeof x === 'object') : [];
  const hoy = new Date();
  const mesActual = hoy.getMonth(), anioActual = hoy.getFullYear();

  // Período mencionado (mes) o, por defecto, el mes actual
  const per = periodoDe(t, hoy);
  const _explicPer = /enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|semana|\bano\b|anual|este mes|mes pasado|mes anterior|del mes|este ano/.test(t);
  const esHist = (/historico|historial|desde (el )?(dia )?1|desde el inicio|desde el principio|desde siempre|de todos los tiempos|acumulado|en total|todo el tiempo|siempre/.test(t))
    || (/quien vendio|vendio mas|mas vendio|historial de venta/.test(t) && !_explicPer);
  const esMes = (v) => { const f = parseFecha(v.fechaVenta || v.fecha); return f && f.getMonth() === per.m && f.getFullYear() === per.y; };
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

  // --- MATERIALES (placas, pilares, terminales, gorritos) POR PERÍODO ---
  if (/(placa|pilar|terminal|gorrito|panel|material|insumo|hace falta|se necesita|cuanto necesito|que necesito)/.test(t)) {
    // Rango de fechas de OBRA según el texto
    const h0 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    const lunesDe = (d) => { const x = new Date(d); const day = (x.getDay() + 6) % 7; x.setDate(x.getDate() - day); x.setHours(0, 0, 0, 0); return x; };
    let a, b, label;
    if (/(manana)/.test(t) && !/semana/.test(t)) { a = new Date(h0); a.setDate(a.getDate() + 1); b = new Date(a); label = 'mañana'; }
    else if (/\bhoy\b/.test(t)) { a = new Date(h0); b = new Date(h0); label = 'hoy'; }
    else if (/semana (que viene|proxima|entrante|siguiente)|proxima semana/.test(t)) { a = lunesDe(h0); a.setDate(a.getDate() + 7); b = new Date(a); b.setDate(b.getDate() + 6); label = 'la semana próxima'; }
    else if (/semana/.test(t)) { a = lunesDe(h0); b = new Date(a); b.setDate(b.getDate() + 6); label = 'esta semana'; }
    else { const mm = periodoDe(t, hoy); a = new Date(mm.y, mm.m, 1); b = new Date(mm.y, mm.m + 1, 0); label = mm.label; }
    const vs = ventas.filter(v => { const f = parseFecha(v.fecha); return f && f >= a && f <= b; });
    if (!vs.length) return 'No hay obras agendadas para ' + label + ', así que no se necesitan materiales. 📭';
    const T = { paneles: 0, pc: 0, term: 0, reja: 0, pil: 0, gor: 0, mt: 0 };
    vs.forEach(v => { const m = calcMaterialesVenta(v); T.paneles += m.paneles; T.pc += m.placasComunes; T.term += m.terminales; T.reja += m.placasReja; T.pil += m.pilaresQty; T.gor += m.gorritos; T.mt += (+v.metros || 0); });
    let out = '*Materiales para ' + label + '* (' + vs.length + ' obras · ' + T.mt.toFixed(1) + ' m):\n';
    out += '• Placas totales: *' + (T.pc + T.term) + '*';
    if (T.term) out += ' (comunes: ' + T.pc + ' + terminales: ' + T.term + ')';
    out += '\n• Pilares: *' + T.pil + '*\n';
    if (T.gor) out += '• Gorritos: *' + T.gor + '*\n';
    if (T.reja) out += '• Placas reja: *' + T.reja + '*\n';
    // Desglose por diseño
    const gD = {};
    vs.forEach(v => { const m = calcMaterialesVenta(v); const k = v.diseno || 'Sin diseño'; gD[k] = gD[k] || { pc: 0, term: 0, reja: 0, pil: 0, gor: 0, mt: 0, n: 0 }; gD[k].pc += m.placasComunes; gD[k].term += m.terminales; gD[k].reja += m.placasReja; gD[k].pil += m.pilaresQty; gD[k].gor += m.gorritos; gD[k].mt += (+v.metros || 0); gD[k].n++; });
    out += '\n*Por diseño:*';
    Object.keys(gD).sort((x, y) => gD[y].mt - gD[x].mt).forEach(k => { const g = gD[k]; out += '\n▸ ' + k + ' (' + g.n + ' obra' + (g.n > 1 ? 's' : '') + ' · ' + g.mt.toFixed(1) + ' m): placas ' + (g.pc + g.term) + (g.term ? ' (term: ' + g.term + ')' : '') + ', pilares ' + g.pil + (g.gor ? ', gorritos ' + g.gor : '') + (g.reja ? ', reja ' + g.reja : ''); });
    return out.trim();
  }

  // --- COMISIONES ---
  if (/comisi/.test(t)) {
    const items = comisiones.filter(c => (+c.mes) === per.m && (+c.anio) === per.y);
    const vendedor = vendedorEnTexto(t);
    const calc = (k) => { const its = items.filter(c => c.vend === k); let tot = 0, mt = 0; its.forEach(c => { tot += (+c.valor || 0); mt += ((String(c.med || '').replace(',', '.').match(/[0-9]+(\.[0-9]+)?/) || [0])[0] * 1); }); const rate = comTasa(tot); return { tot, mt, rate, cob: Math.round(tot * rate / 100), n: its.length }; };
    if (vendedor) {
      const r = calc(vendedor.k);
      if (!r.n) return 'De ' + vendedor.n + ' no hay obras cargadas en ' + per.label + '.';
      if (r.rate === 0) return vendedor.n + ' en ' + per.label + ': ' + fmt(r.tot) + ' en ' + r.n + ' obras. *No comisiona* (faltan ' + fmt(12000000 - r.tot) + ' para llegar al 2%).';
      return vendedor.n + ' en ' + per.label + ': ' + fmt(r.tot) + ' facturado → comisión *' + r.rate + '%* = *' + fmt(r.cob) + '*.';
    }
    let out = '*Comisiones ' + per.label + ':*\n'; let tc = 0;
    COM_VEND.forEach(v => { const r = calc(v.k); tc += r.cob; out += '• ' + v.n + ': ' + fmt(r.tot) + ' → ' + (r.rate ? r.rate + '% = ' + fmt(r.cob) : 'no comisiona') + '\n'; });
    out += '*Total a pagar: ' + fmt(tc) + '*';
    return out.trim();
  }

  // --- VENTAS DE UN VENDEDOR ---
  const vendPreg = vendedorEnTexto(t);
  if (vendPreg && /(vend|factur|cuanto|cuánto|obras|metros|hizo|lleva)/.test(t)) {
    const vs = ventas.filter(esMes).filter(v => ventaEsDe(v, vendPreg));
    if (!vs.length) return vendPreg.n + ' no tiene ventas cargadas en ' + per.label + '.';
    const total = vs.reduce((s, v) => s + totalObraDe(v), 0);
    const metros = vs.reduce((s, v) => s + (+v.metros || 0), 0);
    return vendPreg.n + ' en ' + per.label + ': *' + fmt(total) + '* en ' + vs.length + ' obras (' + metros.toFixed(1) + ' m).';
  }

  // --- DISEÑO MÁS VENDIDO ---
  if (/(dise|modelo|ladrillo|madera)/.test(t)) {
    const vs = ventas.filter(esMes); const g = {};
    vs.forEach(v => { const k = v.diseno || 'Sin diseño'; g[k] = g[k] || { mt: 0, n: 0 }; g[k].mt += (+v.metros || 0); g[k].n++; });
    const arr = Object.entries(g).sort((a, b) => b[1].mt - a[1].mt);
    if (!arr.length) return 'No hay ventas en ' + per.label + '.';
    let out = '*Diseños más vendidos (' + per.label + '):*\n';
    arr.slice(0, 6).forEach((e, i) => { out += (i + 1) + ') ' + e[0] + ' — ' + e[1].mt.toFixed(1) + ' m (' + e[1].n + ' obras)\n'; });
    return out.trim();
  }

  // --- LOCALIDAD MÁS VENDIDA ---
  if (/(localidad|zona|pueblo|ciudad|donde se vend|dónde se vend)/.test(t)) {
    const vs = ventas.filter(esMes); const g = {};
    vs.forEach(v => { const k = v.localidad || 'Sin localidad'; g[k] = g[k] || { mt: 0, n: 0 }; g[k].mt += (+v.metros || 0); g[k].n++; });
    const arr = Object.entries(g).sort((a, b) => b[1].n - a[1].n);
    if (!arr.length) return 'No hay ventas en ' + per.label + '.';
    let out = '*Localidades más vendidas (' + per.label + '):*\n';
    arr.slice(0, 6).forEach((e, i) => { out += (i + 1) + ') ' + e[0] + ' — ' + e[1].n + ' obras (' + e[1].mt.toFixed(1) + ' m)\n'; });
    return out.trim();
  }

  // --- GASTO EN PUBLICIDAD / MARKETING ---
  if (/(publicidad|marketing|anuncio|propaganda)/.test(t)) {
    const gs = movimientos.filter(m => { const f = parseFecha(m.fecha); return f && f.getMonth() === per.m && f.getFullYear() === per.y && (m.cat === 'publicidad' || /public/.test(m.cat || '')); });
    const total = gs.reduce((s, m) => s + (+m.monto || 0), 0);
    return 'Gasto en publicidad en ' + per.label + ': *' + fmt(total) + '* (' + gs.length + ' movimientos).';
  }

  // --- METROS VENDIDOS DEL MES ---
  if (/(metros|mts)/.test(t)) {
    const vs = ventas.filter(esMes);
    const metros = vs.reduce((s, v) => s + (+v.metros || 0), 0);
    return 'Metros vendidos en ' + per.label + ': *' + metros.toFixed(1) + ' m* (' + vs.length + ' obras).';
  }

  // --- FACTURADO / VENDIDO DEL MES ---
  if (/(factur|vend|total|plata|pesos)/.test(t)) {
    const vs = ventas.filter(esMes);
    const total = vs.reduce((s, v) => s + totalObraDe(v), 0);
    const metros = vs.reduce((s, v) => s + (+v.metros || 0), 0);
    return 'En ' + per.label + ': *' + fmt(total) + '* en ' + vs.length + ' obras (' + metros.toFixed(1) + ' m).';
  }

  // --- RANKING DE VENDEDORES ---
  if (/(ranking|vendedor|mejor|vendio mas|mas vendio|historial de venta)/.test(t)) {
    const vs = esHist ? ventas.slice() : ventas.filter(esMes);
    const porVend = {};
    vs.forEach(v => { const vd = COM_VEND.find(x => ventaEsDe(v, x)); const n = vd ? vd.n : (v.vendedor || 'Sin asignar'); porVend[n] = porVend[n] || { total: 0, metros: 0, c: 0 }; porVend[n].total += totalObraDe(v); porVend[n].metros += (+v.metros || 0); porVend[n].c++; });
    const arr = Object.entries(porVend).sort((a, b) => b[1].total - a[1].total).slice(0, 10);
    if (!arr.length) return esHist ? 'Todavía no hay ventas cargadas.' : 'Todavía no hay ventas este mes.';
    const med = ['🥇', '🥈', '🥉'];
    let out = esHist ? '*Ranking histórico (desde el inicio):*\n' : ('*Ranking ' + per.label + ':*\n');
    arr.forEach((e, i) => { out += (med[i] || (i + 1) + ')') + ' ' + e[0] + ' — ' + fmt(e[1].total) + ' · ' + e[1].metros.toFixed(1) + ' m · ' + e[1].c + ' obra' + (e[1].c > 1 ? 's' : '') + '\n'; });
    return out.trim();
  }

  // --- AYUDA ---
  return hola + 'No te entendí del todo 🤔. Probá con:\n' +
    '• *obras de hoy / de mañana / pendientes / de la semana*\n' +
    '• *repasos de hoy* (1 día antes de la obra)\n' +
    '• *materiales de la semana próxima* (placas, pilares, gorritos)\n' +
    '• *metros del mes* / *cuánto se facturó*\n' +
    '• *comisión de Carla* / *comisiones del mes*\n' +
    '• *cuánto vendió Iván*\n' +
    '• *diseño más vendido* / *localidad más vendida*\n' +
    '• *gasto en publicidad* / *ranking de vendedores*\n' +
    '• *ranking histórico* (quién vendió más desde el inicio)';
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
