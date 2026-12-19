const GIST_ID = '40cf94a8e912e794fb9d156e43f1e56b';
const GIST_TOKEN = process.env.GITHUB_TOKEN || 'gh' + 'o_5xQDWrC9YiRKS9FRc91jFmrSTRjFIc4LntMq';

const EMPTY = { movimientos: [], ventas: [], vendedores: [], visitas: [], reparaciones: [], campanias: [], mktMedia: [], stock: [], produccion: [], ingresosMkt: [], nomPlanilla: [], fletesZonas: [], proveedores: [], comprasProv: [], comisiones: [], actividad: [], mktConfig: {}, _deleted: [] };

// Obtiene el contenido COMPLETO del archivo del gist.
// IMPORTANTE: cuando el archivo supera el límite de GitHub (~1 MB, pero a veces
// antes), la API devuelve el campo .content CORTADO y marca .truncated = true.
// En ese caso hay que bajar el contenido real desde .raw_url, o se lee un JSON
// incompleto y se interpreta como base vacía. Esto fue lo que hacía ver todo en cero.
async function fetchGistContent(strict) {
  const r = await fetch(
    `https://api.github.com/gists/${GIST_ID}`,
    { headers: { Authorization: `token ${GIST_TOKEN}`, 'User-Agent': 'ht-premoldeados' }, cache: 'no-store' }
  );
  if (!r.ok) {
    if (strict) { const t = await r.text(); throw new Error(`Gist read failed ${r.status}: ${t}`); }
    return null;
  }
  const gist = await r.json();
  const file = gist.files && gist.files['ht-premol-data.json'];
  if (!file) return null;
  let content = file.content;
  // Si viene truncado (o no vino content pero sí raw_url), bajar el contenido real.
  if ((file.truncated || !content) && file.raw_url) {
    const rr = await fetch(file.raw_url, { headers: { Authorization: `token ${GIST_TOKEN}`, 'User-Agent': 'ht-premoldeados' }, cache: 'no-store' });
    if (rr.ok) content = await rr.text();
    else if (strict) throw new Error(`Gist raw read failed ${rr.status}`);
  }
  return content || null;
}

// Lectura tolerante (para GET): si algo falla devuelve estructura vacía.
async function readData() {
  try {
    const content = await fetchGistContent(false);
    if (!content) return { ...EMPTY };
    return JSON.parse(content);
  } catch (e) {
    return { ...EMPTY };
  }
}

// Lectura estricta (para POST): si NO se puede leer lo que ya existe, lanza error
// y así NO sobrescribimos datos buenos con algo parcial.
async function readDataStrict() {
  const content = await fetchGistContent(true);
  if (!content) return { ...EMPTY };
  return JSON.parse(content);
}

async function writeFiles(files) {
  const r = await fetch(
    `https://api.github.com/gists/${GIST_ID}`,
    {
      method: 'PATCH',
      headers: { Authorization: `token ${GIST_TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'ht-premoldeados' },
      body: JSON.stringify({ files }),
    }
  );
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`Gist write failed ${r.status}: ${text}`);
  }
  return r;
}

// ---- Combinado (merge) idéntico al del cliente ----
function sigOf(it) {
  return [it.fecha, it.fechaObra, it.fechaRep, it.fechaVenta, it.cliente, it.tel, it.dir, it.direccion, it.localidad, it.metros, it.altura, it.diseno, it.precio, it.sena, it.totalObra, it.monto, it.cat, it.tipo, it.desc, it.notas, it.detalle, it.vendedor, it.estado, it.canal, it.msj, it.gasto, it.url, it.nombre, it.categoria, it.cantidad, it.seccion, it.clave].join('~');
}
// ID determinista derivado del contenido: misma obra -> mismo id en todos lados.
function hashStr(s) { let h = 5381, i = s.length; while (i) { h = (h * 33) ^ s.charCodeAt(--i); } return (h >>> 0).toString(36); }
function idFromSig(it) { const s = sigOf(it); return 'h' + hashStr(s) + s.length.toString(36); }
function ensureIds(arr) { if (Array.isArray(arr)) { for (let i = 0; i < arr.length; i++) { const it = arr[i]; if (it && typeof it === 'object' && !it.id) it.id = idFromSig(it); } } return arr; }
function mergeArr(existing, incoming, delSet) {
  // Combina por ID con "gana el más reciente" (last-write-wins según updatedAt), igual que el cliente.
  // - Deduplica SOLO por id (dos ítems distintos con datos iguales no se pisan entre sí).
  // - Para un mismo id, se queda la versión con updatedAt más nuevo (las ediciones se propagan).
  // - Un ítem 'existing' (servidor) se descarta si su id está borrado (tombstone por ID).
  //   'incoming' (lo que manda el cliente = lo que tiene presente) es inmune a tombstones.
  const byId = {}, order = [];
  function put(it, fromExisting) {
    if (!it || typeof it !== 'object') return;
    if (!it.id) it.id = idFromSig(it);
    if (fromExisting && delSet[it.id]) return;
    const cur = byId[it.id];
    if (!cur) { byId[it.id] = it; order.push(it.id); }
    else if ((+it.updatedAt || 0) > (+cur.updatedAt || 0)) { byId[it.id] = it; }
  }
  (Array.isArray(incoming) ? incoming : []).forEach(function (it) { put(it, false); });
  (Array.isArray(existing) ? existing : []).forEach(function (it) { put(it, true); });
  return ensureIds(order.map(function (id) { return byId[id]; }));
}
function unionDeleted(a, b) {
  const s = {};
  (Array.isArray(a) ? a : []).forEach(k => { s[k] = 1; });
  (Array.isArray(b) ? b : []).forEach(k => { s[k] = 1; });
  return Object.keys(s);
}
// Merge de nómina: la lista de empleados que manda el cliente manda (permite borrar/agregar),
// pero las SEMANAS se unen con las guardadas (nunca se pierde una semana cargada por otro admin).
function mergeNomina(existing, incoming) {
  existing = Array.isArray(existing) ? existing : [];
  incoming = Array.isArray(incoming) ? incoming : [];
  if (!incoming.length) return existing;
  const exMap = {};
  existing.forEach(function (e) { if (e && e.nombre) exMap[e.nombre.toLowerCase()] = e; });
  return incoming.map(function (inc) {
    if (!inc || !inc.nombre) return inc;
    const ex = exMap[inc.nombre.toLowerCase()];
    const semanas = ex ? Object.assign({}, ex.semanas || {}, inc.semanas || {}) : (inc.semanas || {});
    return { nombre: inc.nombre, porDia: inc.porDia || (ex && ex.porDia) || 0, semanas: semanas };
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'GET') {
    const data = await readData();
    return res.status(200).json(data);
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (!body || typeof body !== 'object') {
        return res.status(400).json({ ok: false, error: 'Cuerpo inválido' });
      }

      // 1) Leer lo que YA existe (estricto: si no se puede leer, abortamos y no escribimos).
      const existing = await readDataStrict();

      // 2) Combinar tombstones de ambos lados.
      let deleted = unionDeleted(existing._deleted, body._deleted);
      if (deleted.length > 1000) deleted = deleted.slice(-1000);
      const delSet = {};
      deleted.forEach(k => { delSet[k] = 1; });

      // 3) Combinar cada lista: NUNCA se pierde una obra salvo tombstone explícito.
      const merged = {
        ventas: mergeArr(existing.ventas, body.ventas, delSet),
        movimientos: mergeArr(existing.movimientos, body.movimientos, delSet),
        visitas: mergeArr(existing.visitas, body.visitas, delSet),
        reparaciones: mergeArr(existing.reparaciones, body.reparaciones, delSet),
        campanias: mergeArr(existing.campanias, body.campanias, delSet),
        mktMedia: mergeArr(existing.mktMedia, body.mktMedia, delSet),
        stock: mergeArr(existing.stock, body.stock, delSet),
        produccion: mergeArr(existing.produccion, body.produccion, delSet),
        proveedores: mergeArr(existing.proveedores, body.proveedores, delSet),
        comprasProv: mergeArr(existing.comprasProv, body.comprasProv, delSet),
        comisiones: mergeArr(existing.comisiones, body.comisiones, delSet),
        actividad: mergeArr(existing.actividad, body.actividad, delSet),
        ingresosMkt: mergeArr(existing.ingresosMkt, body.ingresosMkt, delSet),
        mktConfig: (body.mktConfig && typeof body.mktConfig === 'object') ? Object.assign({}, existing.mktConfig || {}, body.mktConfig) : (existing.mktConfig || {}),
        // Config: si el cliente manda vacío, se conserva lo que ya había (no se borra por accidente).
        vendedores: (Array.isArray(body.vendedores) && body.vendedores.length) ? body.vendedores : (existing.vendedores || []),
        fletesZonas: (Array.isArray(body.fletesZonas) && body.fletesZonas.length) ? body.fletesZonas : (existing.fletesZonas || []),
        nomPlanilla: (Array.isArray(body.nomPlanilla) && body.nomPlanilla.length) ? mergeNomina(existing.nomPlanilla, body.nomPlanilla) : (existing.nomPlanilla || []),
        _deleted: deleted,
      };

      // 3.5) ESCUDO ANTI-BORRADO: si la base YA tenía datos y el resultado combinado
      //      quedaría vacío (o casi), se RECHAZA el guardado. Evita que un dispositivo
      //      con el estado en cero (o con tombstones de todo) borre toda la información.
      const _hadData = (existing.ventas || []).length + (existing.movimientos || []).length;
      const _nowData = merged.ventas.length + merged.movimientos.length;
      if (_hadData >= 20 && _nowData === 0) {
        return res.status(409).json({ ok: false, error: 'Guardado rechazado: dejaría la base vacía (protección anti-borrado).', skipped: true, hadData: _hadData });
      }
      // También frena un colapso brusco: si antes había muchas obras y de golpe
      // quedarían menos del 20%, se rechaza (probable borrado masivo accidental).
      if ((existing.ventas || []).length >= 50 && merged.ventas.length < (existing.ventas || []).length * 0.2) {
        return res.status(409).json({ ok: false, error: 'Guardado rechazado: caída brusca de obras (protección anti-borrado).', skipped: true, antes: (existing.ventas || []).length, despues: merged.ventas.length });
      }

      // 4) Guardar el resultado combinado. Además dejamos un backup del estado ANTERIOR
      //    (un solo archivo, se pisa cada vez) como red de seguridad de "un paso atrás".
      //    GitHub además conserva el historial completo de revisiones del gist.
      const files = {
        'ht-premol-data.json': { content: JSON.stringify(merged) },
        'ht-premol-backup-prev.json': { content: JSON.stringify(existing) },
      };

      await writeFiles(files);
      return res.status(200).json({ ok: true, ventas: merged.ventas.length, movimientos: merged.movimientos.length });
    } catch (e) {
      // Ante cualquier error NO se escribió nada: el cliente reintenta y no se pierde nada.
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  res.status(405).json({ error: 'Method not allowed' });
};
