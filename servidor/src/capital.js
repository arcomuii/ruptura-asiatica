// Capital.com EURUSD. MODO=demo usa el host demo; MODO=real el host real.
// Sin credenciales en .env no envía nada (simula y lo dice en el log).
const cfg = require('./config');
const { log, calcularTamano } = require('./comun');
const HOST = cfg.MODO === 'real'
  ? 'https://api-capital.backend-capital.com'
  : 'https://demo-api-capital.backend-capital.com';
const EPIC = 'EURUSD';

async function sesion() {
  if (!cfg.CAPITAL_API_KEY || !cfg.CAPITAL_IDENTIFIER || !cfg.CAPITAL_PASSWORD) return null;
  const res = await fetch(`${HOST}/api/v1/session`, {
    method: 'POST',
    headers: { 'X-CAP-API-KEY': cfg.CAPITAL_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: cfg.CAPITAL_IDENTIFIER, password: cfg.CAPITAL_PASSWORD }),
  });
  if (!res.ok) throw new Error(`Capital.com sesión HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const cst = res.headers.get('cst'), token = res.headers.get('x-security-token');
  if (!cst || !token) throw new Error('Capital.com no devolvió CST / X-SECURITY-TOKEN.');
  return { 'X-CAP-API-KEY': cfg.CAPITAL_API_KEY, CST: cst, 'X-SECURITY-TOKEN': token, 'Content-Type': 'application/json' };
}
async function posiciones(headers) {
  const j = await (await fetch(`${HOST}/api/v1/positions`, { headers })).json();
  return (j.positions || []).filter(p => p.market?.epic === EPIC);
}

async function abrir(senal) {
  const size = calcularTamano({ broker: 'capital', entry: senal.entry, sl: senal.sl });
  const registro = {
    broker: 'capital', instrumento: EPIC, dir: senal.dir,
    entry: senal.entry, sl: senal.sl, tp: senal.tp, qty: size.qty,
    riesgo: +size.riesgoReal.toFixed(2), nocional: +size.nocional.toFixed(2),
    margen: +size.margen.toFixed(2), apalancamiento: cfg.APALANCAMIENTO,
    modo: cfg.MODO, abiertaEn: Date.now(),
  };
  log(`Capital.com EURUSD ${senal.dir} ~${senal.entry.toFixed(5)} | SL ${senal.sl.toFixed(5)} | TP ${senal.tp.toFixed(5)} (1.5R) | ` +
    `${size.qty} unidades | posición $${size.nocional.toFixed(2)} | pérdida si toca SL $${size.riesgoReal.toFixed(2)}`);
  const headers = await sesion();
  if (!headers) {
    log(`SIMULACIÓN Capital.com (sin credenciales en .env, host ${cfg.MODO}): no se envió ninguna orden.`);
    return { ...registro, simulada: true };
  }
  if ((await posiciones(headers)).length) throw new Error('Ya hay una posición EURUSD abierta en Capital.com. No se abre otra.');
  const body = {
    epic: EPIC, direction: senal.dir === 'LONG' ? 'BUY' : 'SELL',
    size: size.qty, guaranteedStop: false,
    stopLevel: Number(senal.sl.toFixed(5)), profitLevel: Number(senal.tp.toFixed(5)),
  };
  const res = await fetch(`${HOST}/api/v1/positions`, { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.dealReference) throw new Error(`Capital.com rechazó la orden HTTP ${res.status}: ${JSON.stringify(j).slice(0, 200)}`);
  const conf = await (await fetch(`${HOST}/api/v1/confirms/${j.dealReference}`, { headers })).json();
  log(`Capital.com (${cfg.MODO}): ${conf.dealStatus || 'sin estado'} dealId ${conf.dealId || '?'} nivel ${conf.level ?? '?'} tamaño ${conf.size ?? size.qty}`);
  if (conf.dealStatus !== 'ACCEPTED') throw new Error('Capital.com no aceptó la operación; revisa la confirmación en el log.');
  return { ...registro, dealId: conf.dealId, entry: Number(conf.level) || senal.entry };
}

async function cerrar(registro, motivo) {
  const headers = await sesion();
  if (!headers || registro.simulada || !registro.dealId) {
    log(`Cierre ${motivo} (simulación/demo sin dealId): ${registro.dir} EURUSD.`);
    return;
  }
  const res = await fetch(`${HOST}/api/v1/positions/${registro.dealId}`, { method: 'DELETE', headers });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Capital.com cierre HTTP ${res.status}: ${JSON.stringify(j).slice(0, 200)}`);
  log(`Cierre ${motivo} enviado a Capital.com, dealReference ${j.dealReference || '?'}.`);
}

async function sigueAbierta(registro) {
  const headers = await sesion();
  if (!headers || registro.simulada || !registro.dealId) return null; // se vigila por precio
  const abiertas = await posiciones(headers);
  return abiertas.some(p => String(p.position?.dealId) === String(registro.dealId));
}

module.exports = { abrir, cerrar, sigueAbierta };
