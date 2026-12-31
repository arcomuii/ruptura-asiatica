const cfg = require('./config');

function ahoraMty() {
  return new Date().toLocaleString('es-MX', { timeZone: 'America/Monterrey', hour12: false });
}
function log(...args) { console.log(`[${ahoraMty()} Monterrey]`, ...args); }
function diaMty(t = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Monterrey' }).format(new Date(t));
}
function horaMty(t = Date.now()) {
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Monterrey', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(t));
  const o = Object.fromEntries(p.map(x => [x.type, Number(x.value)]));
  return { h: o.hour % 24, m: o.minute };
}
function diaSemanaMty(t = Date.now()) { // 0=domingo ... 6=sábado, en Monterrey
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Monterrey', weekday: 'short' }).format(new Date(t));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(s);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function telegram(texto) {
  if (!cfg.TELEGRAM_BOT_TOKEN || !cfg.TELEGRAM_CHAT_ID) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${cfg.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.TELEGRAM_CHAT_ID, text: texto }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) { log('Telegram error:', res.status, j.description || ''); return false; }
    return true;
  } catch (e) { log('Telegram error:', e.message); return false; }
}

// ATR(14) promedio simple de rangos verdaderos (igual que los scripts probados).
function atrSeries(candles, p = 14) {
  const out = []; let s = 0;
  candles.forEach((c, i) => {
    const prev = i ? candles[i - 1].c : c.c;
    const tr = i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - prev), Math.abs(c.l - prev));
    s += tr;
    if (i >= p) {
      const pc = candles[i - p], pp = candles[i - p - 1] ? candles[i - p - 1].c : pc.c;
      s -= Math.max(pc.h - pc.l, Math.abs(pc.h - pp), Math.abs(pc.l - pp));
    }
    out.push(s / Math.min(p, i + 1));
  });
  return out;
}

// Tamaño de posición. Nunca redondea hacia arriba.
// broker: 'bitunix' (qty BTC, paso = decimales base) | 'capital' (unidades enteras)
// riesgoUsd / riesgoMaxUsd / montoPosicionUsd: valores vigentes (recalculados
// según capital si RIESGO_PCT está activo; por defecto los fijos de .env).
// Candado: si el mínimo del broker obliga a arriesgar más que el riesgo
// objetivo pero no más que riesgoMaxUsd, se abre con el mínimo; si ni el
// candado alcanza, se bloquea y no se abre.
function calcularTamano({ broker, entry, sl, pasoDecimales = 6,
  riesgoUsd = cfg.RIESGO_USD, riesgoMaxUsd = cfg.RIESGO_MAX_USD,
  montoPosicionUsd = cfg.MONTO_POSICION_USD }) {
  const slDist = Math.abs(entry - sl);
  if (!(slDist > 0)) throw new Error('Distancia al SL inválida.');
  let qtyRaw, riesgoObjetivo;
  if (cfg.MONTO_MODO === 'posicion') {
    qtyRaw = montoPosicionUsd / entry;
    riesgoObjetivo = riesgoMaxUsd;
  } else {
    qtyRaw = riesgoUsd / slDist;
    riesgoObjetivo = riesgoUsd;
  }
  let qty;
  if (broker === 'capital') {
    qty = Math.floor(qtyRaw);
    if (qty < cfg.CAPITAL_MIN_UNIDADES) {
      const riesgoMinimo = cfg.CAPITAL_MIN_UNIDADES * slDist;
      if (riesgoMinimo <= riesgoMaxUsd) {
        qty = cfg.CAPITAL_MIN_UNIDADES; // el candado lo permite
      } else {
        throw new Error(`Bloqueado: salen ${qty} unidades, debajo del mínimo ${cfg.CAPITAL_MIN_UNIDADES} de Capital.com. ` +
          `El mínimo arriesgaría $${riesgoMinimo.toFixed(2)} y tu candado es $${riesgoMaxUsd.toFixed(2)} ` +
          `(riesgo objetivo $${riesgoObjetivo.toFixed(2)}). No se abre.`);
      }
    }
  } else {
    const m = Math.pow(10, pasoDecimales);
    qty = Math.floor(qtyRaw * m + 1e-9) / m;
    if (!(qty > 0)) throw new Error('Bloqueado: cantidad BTC redondeada a 0 con el paso del par. No se abre.');
  }
  const riesgoReal = qty * slDist;
  if (cfg.MONTO_MODO === 'posicion' && riesgoReal > riesgoMaxUsd) {
    throw new Error(`Bloqueado: la posición de $${montoPosicionUsd} arriesgaría $${riesgoReal.toFixed(2)} ` +
      `si toca el SL, arriba de tu candado $${riesgoMaxUsd.toFixed(2)}. No se abre.`);
  }
  const nocional = qty * entry;
  return { qty, slDist, riesgoReal, riesgoMaxUsd, nocional, margen: nocional / cfg.APALANCAMIENTO };
}

// Guarda de niveles: SL del lado correcto y TP a 1.5R de la entrada
// (tolerancia por redondeo del broker). Si no cuadra, NO se abre.
// Nació del bug 2026-12-31: niveles anclados a otra entrada daban TP a 0.41R.
function validarNiveles(dir, entry, sl, tp, tpR = 1.5) {
  if (![entry, sl, tp].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error(`Niveles inválidos: entrada ${entry}, SL ${sl}, TP ${tp}. No se abre.`);
  }
  const slDist = dir === 'LONG' ? entry - sl : sl - entry;
  const tpDist = dir === 'LONG' ? tp - entry : entry - tp;
  if (!(slDist > 0) || !(tpDist > 0)) {
    throw new Error(`SL/TP del lado equivocado para ${dir}: entrada ${entry}, SL ${sl}, TP ${tp}. No se abre.`);
  }
  const ratio = tpDist / slDist;
  if (Math.abs(ratio - tpR) > 0.02) {
    throw new Error(`TP a ${ratio.toFixed(2)}R, no a ${tpR}R: entrada ${entry}, SL ${sl}, TP ${tp}. No se abre.`);
  }
  return true;
}

// Guarda de precio vigente: no abrir si ya pasó TP/SL o se alejó >0.5R de la
// entrada ancla (si el precio ya está lejos, los niveles quedaron viejos;
// el bug 2026-12-31 ancló 1425 USD lejos con R=1838 y la guarda de 1R pasó).
function precioVigente(dir, entry, sl, tp, precio) {
  const R = Math.abs(entry - sl);
  if (dir === 'LONG' && (precio >= tp || precio <= sl)) return false;
  if (dir === 'SHORT' && (precio <= tp || precio >= sl)) return false;
  if (Math.abs(precio - entry) > 0.5 * R) return false;
  return true;
}

module.exports = { log, diaMty, horaMty, diaSemanaMty, sleep, telegram, atrSeries, calcularTamano, precioVigente, validarNiveles };
