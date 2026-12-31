// Bitunix futuros perpetuos BTCUSDT. Firma doble SHA256 (probada en el bot en vivo).
// Solo envía órdenes si MODO=real y hay credenciales; en demo simula.
const crypto = require('crypto');
const cfg = require('./config');
const { log, sleep, calcularTamano, validarNiveles } = require('./comun');
const BASE = 'https://fapi.bitunix.com';
const SYMBOL = 'BTCUSDT';

const sha256 = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

async function request(path, method = 'GET', body = null, query = {}) {
  const queryStr = Object.keys(query).sort().map(k => `${k}=${query[k]}`).join('&');
  const queryParams = Object.keys(query).sort().map(k => `${k}${query[k]}`).join('');
  const bodyStr = body ? JSON.stringify(Object.fromEntries(Object.keys(body).sort().map(k => [k, body[k]]))) : '';
  const nonce = crypto.randomBytes(32).toString('hex');
  const timestamp = String(Date.now());
  const digest = sha256(nonce + timestamp + cfg.BITUNIX_API_KEY + queryParams + bodyStr);
  const sign = sha256(digest + cfg.BITUNIX_API_SECRET);
  const res = await fetch(BASE + path + (queryStr ? `?${queryStr}` : ''), {
    method,
    headers: { 'api-key': cfg.BITUNIX_API_KEY, nonce, timestamp, sign, language: 'en-US', 'Content-Type': 'application/json' },
    body: body ? bodyStr : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Bitunix HTTP ${res.status}: ${JSON.stringify(j).slice(0, 200)}`);
  if (j.code !== 0) throw new Error(`Bitunix code ${j.code}: ${j.msg || JSON.stringify(j).slice(0, 200)}`);
  return j.data;
}

async function precision() {
  const res = await fetch(`${BASE}/api/v1/futures/market/trading_pairs`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.code !== 0 || !Array.isArray(j.data)) throw new Error(`trading_pairs HTTP ${res.status}`);
  const p = j.data.find(x => x.symbol === SYMBOL);
  if (!p) throw new Error('BTCUSDT no está en trading_pairs de Bitunix.');
  return { base: p.basePrecision, quote: p.quotePrecision, min: Number(p.minTradeVolume) };
}
function redondearPrecio(p, decimales, dir) {
  const m = Math.pow(10, decimales);
  return (dir < 0 ? Math.floor(p * m + 1e-9) : Math.ceil(p * m - 1e-9)) / m;
}

async function posicionesAbiertas() {
  const data = await request('/api/v1/futures/position/get_pending_positions', 'GET', null, { symbol: SYMBOL });
  const list = Array.isArray(data) ? data : (data?.positionList || data?.list || data?.positions || []);
  return list.filter(p => p.symbol === SYMBOL && Number(p.qty) > 0);
}

// Saldo de futuros en USDT para recalcular el riesgo (interés compuesto).
// Solo lectura; sin claves devuelve null y el llamador usa el último valor
// conocido o los fijos de .env. Capital = equity/balance total si viene;
// si no, el disponible.
async function saldo() {
  if (!cfg.BITUNIX_API_KEY || !cfg.BITUNIX_API_SECRET) return null;
  const cuenta = await request('/api/v1/futures/account', 'GET', null, { marginCoin: 'USDT' });
  const capital = Number(cuenta?.equity ?? cuenta?.balance ?? cuenta?.available ?? NaN);
  return Number.isFinite(capital) && capital > 0 ? capital : null;
}

// Abre la operación (o la simula en demo). Devuelve el registro para el estado.
// tamano: valores de riesgo vigentes (recalculados según capital o fijos).
async function abrir(senal, tamano = {}) {
  validarNiveles(senal.dir, senal.entry, senal.sl, senal.tp);
  const prec = await precision();
  const size = calcularTamano({ broker: 'bitunix', entry: senal.entry, sl: senal.sl, pasoDecimales: prec.base, ...tamano });
  if (prec.min > 0 && size.qty < prec.min) {
    // El candado puede permitir abrir con el mínimo del broker.
    const riesgoMinimo = prec.min * Math.abs(senal.entry - senal.sl);
    if (riesgoMinimo <= size.riesgoMaxUsd) {
      size.qty = prec.min;
      size.riesgoReal = riesgoMinimo;
      size.nocional = size.qty * senal.entry;
      size.margen = size.nocional / cfg.APALANCAMIENTO;
    } else {
      throw new Error(`Bloqueado: cantidad ${size.qty} BTC debajo del mínimo ${prec.min} de Bitunix; ` +
        `el mínimo arriesgaría $${riesgoMinimo.toFixed(2)} y tu candado es $${size.riesgoMaxUsd.toFixed(2)}. No se abre.`);
    }
  }
  const isLong = senal.dir === 'LONG';
  const slPx = redondearPrecio(senal.sl, prec.quote, isLong ? -1 : 1);
  const tpPx = redondearPrecio(senal.tp, prec.quote, isLong ? 1 : -1);
  const registro = {
    broker: 'bitunix', instrumento: SYMBOL, dir: senal.dir,
    entry: senal.entry, sl: slPx, tp: tpPx, qty: size.qty,
    riesgo: +size.riesgoReal.toFixed(2), nocional: +size.nocional.toFixed(2),
    margen: +size.margen.toFixed(2), apalancamiento: cfg.APALANCAMIENTO,
    modo: cfg.MODO, abiertaEn: Date.now(),
  };
  log(`Bitunix ${senal.dir} ~${senal.entry.toFixed(2)} | SL ${slPx} | TP ${tpPx} (1.5R) | qty ${size.qty} BTC | ` +
    `posición $${size.nocional.toFixed(2)} | margen aprox $${size.margen.toFixed(2)} a ${cfg.APALANCAMIENTO}x | ` +
    `pérdida si toca SL $${size.riesgoReal.toFixed(2)}`);

  if (cfg.MODO !== 'real') {
    log('SIMULACIÓN Bitunix (MODO=demo): no se envió ninguna orden.');
    log('Payload que se enviaría:', JSON.stringify({
      symbol: SYMBOL, side: isLong ? 'BUY' : 'SELL', orderType: 'MARKET', qty: String(size.qty),
      slPrice: slPx.toFixed(prec.quote), slStopType: 'MARK_PRICE', slOrderType: 'MARKET', reduceOnly: false,
    }));
    return { ...registro, simulada: true };
  }
  if (!cfg.BITUNIX_API_KEY || !cfg.BITUNIX_API_SECRET) {
    throw new Error('MODO=real sin BITUNIX_API_KEY/BITUNIX_API_SECRET en .env. No se abrió nada.');
  }
  // Saldo y posición previa: si algo no se puede verificar, no se abre.
  const cuenta = await request('/api/v1/futures/account', 'GET', null, { marginCoin: 'USDT' });
  const disponible = Number(cuenta?.available ?? cuenta?.balance ?? NaN);
  if (!Number.isFinite(disponible)) throw new Error('No se pudo leer el saldo de futuros. No se abrió nada.');
  if (disponible < size.margen) throw new Error(`Saldo insuficiente: disponible $${disponible}, margen aprox $${size.margen.toFixed(2)}. No se abrió nada.`);
  if ((await posicionesAbiertas()).length) throw new Error('Ya hay una posición BTCUSDT abierta en Bitunix. No se abre otra.');

  // Margen aislado + apalancamiento configurado (antes de abrir).
  await request('/api/v1/futures/account/change_margin_mode', 'POST',
    { symbol: SYMBOL, marginCoin: 'USDT', marginMode: 'ISOLATION' });
  await request('/api/v1/futures/account/change_leverage', 'POST',
    { symbol: SYMBOL, marginCoin: 'USDT', leverage: cfg.APALANCAMIENTO });
  log(`Margen ISOLATION y apalancamiento ${cfg.APALANCAMIENTO}x aplicados en Bitunix.`);

  const modoPos = (await request('/api/v1/futures/account/position_mode', 'GET'))?.positionMode;
  const body = {
    symbol: SYMBOL, side: isLong ? 'BUY' : 'SELL', orderType: 'MARKET',
    qty: size.qty.toFixed(prec.base),
    slPrice: slPx.toFixed(prec.quote), slStopType: 'MARK_PRICE', slOrderType: 'MARKET',
    clientId: `asiatico-${Date.now()}`, reduceOnly: false,
  };
  if (modoPos === 'HEDGE') body.tradeSide = 'OPEN';
  const open = await request('/api/v1/futures/trade/place_order', 'POST', body);
  if (!open?.orderId) throw new Error('Bitunix no devolvió orderId; revisa la cuenta antes de reintentar.');
  log(`Apertura confirmada en Bitunix, orderId ${open.orderId}.`);

  // TP real vía tpsl/place_order (exige positionId).
  let posicion = null;
  for (let intento = 1; intento <= 4 && !posicion; intento++) {
    const abiertas = await posicionesAbiertas();
    posicion = abiertas.sort((a, b) => Math.abs(Number(a.qty) - size.qty) - Math.abs(Number(b.qty) - size.qty))[0] || null;
    if (!posicion && intento < 4) await sleep(2000);
  }
  if (!posicion?.positionId) {
    const e = new Error(`La posición SÍ se abrió (orderId ${open.orderId}) pero no se encontró para colocar el TP. Pon el TP ${tpPx} a mano en Bitunix.`);
    e.abierta = { ...registro, orderId: open.orderId };
    throw e;
  }
  try {
    const tp = await request('/api/v1/futures/tpsl/place_order', 'POST', {
      symbol: SYMBOL, positionId: posicion.positionId,
      tpPrice: tpPx.toFixed(prec.quote), tpStopType: 'MARK_PRICE',
      tpOrderType: 'MARKET', tpQty: size.qty.toFixed(prec.base),
    });
    log(`TP colocado en Bitunix a ${tpPx}, orderId ${tp?.orderId}.`);
    return { ...registro, orderId: open.orderId, positionId: posicion.positionId, tpOrderId: tp?.orderId };
  } catch (e) {
    const err = new Error(`La posición SÍ se abrió (orderId ${open.orderId}) pero el TP falló: ${e.message}. Pon el TP ${tpPx} a mano en Bitunix.`);
    err.abierta = { ...registro, orderId: open.orderId, positionId: posicion.positionId };
    throw err;
  }
}

// Cierre forzado (7 días) en real; en demo solo se registra.
async function cerrar(registro, motivo) {
  if (cfg.MODO !== 'real' || registro.simulada) { log(`Cierre ${motivo} (simulación/demo): ${registro.dir} BTCUSDT.`); return; }
  const prec = await precision();
  const modoPos = (await request('/api/v1/futures/account/position_mode', 'GET'))?.positionMode;
  const body = {
    symbol: SYMBOL, side: registro.dir === 'LONG' ? 'SELL' : 'BUY', orderType: 'MARKET',
    qty: Number(registro.qty).toFixed(prec.base), reduceOnly: true,
    clientId: `asiatico-cierre-${Date.now()}`,
  };
  if (modoPos === 'HEDGE') { body.tradeSide = 'CLOSE'; body.positionId = registro.positionId; }
  const r = await request('/api/v1/futures/trade/place_order', 'POST', body);
  log(`Cierre ${motivo} enviado a Bitunix, orderId ${r?.orderId}.`);
}

async function sigueAbierta(registro) {
  if (cfg.MODO !== 'real' || registro.simulada) return null; // se vigila por precio
  const abiertas = await posicionesAbiertas();
  return abiertas.some(p => String(p.positionId) === String(registro.positionId));
}

module.exports = { abrir, cerrar, sigueAbierta, precision, saldo };
