// Capital.com EURUSD. MODO=demo usa el host demo; MODO=real el host real.
// Sin credenciales en .env no envía nada (simula y lo dice en el log).
const cfg = require('./config');
const { log, calcularTamano, validarNiveles } = require('./comun');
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

// Saldo de la cuenta (USD) para recalcular el riesgo (interés compuesto).
// GET /api/v1/accounts con la sesión de .env (demo o real según MODO).
// Sin credenciales, o si la cuenta no está en USD, devuelve null y el
// llamador usa el último valor conocido o los fijos de .env.
async function saldo() {
  const headers = await sesion();
  if (!headers) return null;
  const res = await fetch(`${HOST}/api/v1/accounts`, { headers });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(j.accounts) || !j.accounts.length) {
    throw new Error(`Capital.com cuentas HTTP ${res.status}: ${JSON.stringify(j).slice(0, 160)}`);
  }
  const cuenta = j.accounts.find(a => a.preferred) || j.accounts[0];
  if (cuenta.currency && cuenta.currency !== 'USD') {
    log(`Capital.com: cuenta en ${cuenta.currency}, no USD; no se usa para recalcular riesgo.`);
    return null;
  }
  const capital = Number(cuenta.balance?.balance ?? cuenta.balance ?? NaN);
  return Number.isFinite(capital) && capital > 0 ? capital : null;
}

// tamano: valores de riesgo vigentes (recalculados según capital o fijos).
async function abrir(senal, tamano = {}) {
  validarNiveles(senal.dir, senal.entry, senal.sl, senal.tp);
  const size = calcularTamano({ broker: 'capital', entry: senal.entry, sl: senal.sl, ...tamano });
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

// Velas históricas EURUSD del propio broker:
// GET /api/v1/prices/{epic}?resolution=HOUR_4|WEEK|MINUTE_15&max=N
// Requiere sesión (misma clave de .env; host demo/real según MODO).
// Precios bid/ask -> se usa el punto medio. snapshotTimeUTC viene en UTC;
// las velas 4H deben abrir en horas UTC múltiplos de 4 (= 18/22/02/06/10/14
// Monterrey, UTC-6 todo el año); si no cuadran, se rechaza y el llamador
// cae a TwelveData. PENDIENTE de validar con la cuenta demo de Mago:
// alineación exacta de las velas 4H/semanales y el máximo de barras (max).
const RESOLUCION = { '4h': 'HOUR_4', '1week': 'WEEK', '15min': 'MINUTE_15' };
const DURACION_MS = { '4h': 4 * 3600e3, '1week': 7 * 24 * 3600e3, '15min': 15 * 60e3 };
function tieneCredenciales() {
  return Boolean(cfg.CAPITAL_API_KEY && cfg.CAPITAL_IDENTIFIER && cfg.CAPITAL_PASSWORD);
}
async function velas(intervalo = '4h', cantidad = 200) {
  const headers = await sesion();
  if (!headers) throw new Error('Capital.com sin credenciales en .env para velas');
  const res = await fetch(
    `${HOST}/api/v1/prices/${EPIC}?resolution=${RESOLUCION[intervalo]}&max=${cantidad}`,
    { headers });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(j.prices) || !j.prices.length) {
    throw new Error(`Capital.com velas HTTP ${res.status}: ${JSON.stringify(j).slice(0, 160)}`);
  }
  const mid = p => (Number(p.bid) + Number(p.ask)) / 2;
  const out = j.prices.map(p => {
    const t = Date.parse(/Z$/.test(p.snapshotTimeUTC) ? p.snapshotTimeUTC : p.snapshotTimeUTC + 'Z');
    return { t, o: mid(p.openPrice), h: mid(p.highPrice), l: mid(p.lowPrice),
             c: mid(p.closePrice), cierre: t + DURACION_MS[intervalo] };
  }).filter(c => Number.isFinite(c.t) && Number.isFinite(c.c)).sort((a, b) => a.t - b.t);
  if (!out.length) throw new Error('Capital.com velas sin datos válidos');
  if (intervalo === '4h' && out.some(c => new Date(c.t).getUTCHours() % 4 !== 0)) {
    throw new Error('Capital.com velas 4H no alineadas a 18/22/02/06 Monterrey');
  }
  return out;
}

module.exports = { abrir, cerrar, sigueAbierta, velas, tieneCredenciales, saldo };
