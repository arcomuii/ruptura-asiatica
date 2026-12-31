// Detección de la ruptura asiática 4H (misma lógica de los scripts probados).
// Fuente de velas configurable (.env): BTC bitunix (perpetuo, default) o
// binance (spot); EURUSD capital (broker, default) o twelvedata. Si la
// fuente elegida falla o trae datos viejos, se usa la alterna y se registra;
// nunca se opera con velas viejas (la vela de ruptura debe haber cerrado
// hace menos de 5 horas).
const cfg = require('./config');
const { atrSeries, horaMty, sleep, log } = require('./comun');
const capital = require('./capital');
const ultimaFuente = {}; // fuente que realmente entregó las últimas velas
const TP_R = 1.5;

function esVelaRuptura(tMs) { const { h } = horaMty(tMs); return h >= 2 && h < 7; } // 02:00 o 06:00 Monterrey

// ---------- BTC ----------
const DUR_MS = { '1m': 60e3, '15m': 15 * 60e3, '4h': 4 * 3600e3, '1w': 7 * 24 * 3600e3,
                 '15min': 15 * 60e3, '1week': 7 * 24 * 3600e3 };
// Frescura: la última vela no puede ser vieja (BTC 24/7; EURUSD tolera el
// fin de semana en 4H/semanal, pero la ruptura se valida aparte al operar).
function validarFrescura(velas, intervalo, esBtc) {
  const dur = DUR_MS[intervalo];
  const maxEdad = intervalo === '1w' || intervalo === '1week' ? 14 * 24 * 3600e3
    : esBtc ? dur * 3 : Math.max(dur * 3, 72 * 3600e3);
  const ultima = velas[velas.length - 1];
  if (!ultima || Date.now() - ultima.t > maxEdad) {
    throw new Error(`velas ${intervalo} viejas (última ${ultima ? new Date(ultima.t).toISOString() : 'ninguna'})`);
  }
  return velas;
}
// Bitunix perpetuo BTCUSDT, klines públicos sin clave (verificado en vivo
// 2026-12-29: 4H abre en horas UTC múltiplos de 4 = 18/22/02/06 Monterrey;
// cierra ~$14-28 abajo del spot de Binance ese día, es perpetuo vs spot).
async function velasBtcBitunix(intervalo = '4h', limite = 100) {
  const res = await fetch('https://fapi.bitunix.com/api/v1/futures/market/kline' +
    `?symbol=BTCUSDT&interval=${intervalo}&limit=${limite}`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.code !== 0 || !Array.isArray(j.data) || !j.data.length) {
    throw new Error(`Bitunix klines HTTP ${res.status} code ${j.code}: ${j.msg || 'sin velas'}`);
  }
  return j.data.map(k => ({ t: +k.time, o: +k.open, h: +k.high, l: +k.low, c: +k.close,
                            cierre: +k.time + DUR_MS[intervalo] }))
    .sort((a, b) => a.t - b.t);
}
async function velasBtcBinance(intervalo = '4h', limite = 100) {
  const bases = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api.binance.us'];
  let ultimoError;
  for (const base of bases) {
    try {
      const res = await fetch(`${base}/api/v3/klines?symbol=BTCUSDT&interval=${intervalo}&limit=${limite}`);
      const raw = await res.json();
      if (!Array.isArray(raw) || !raw.length) throw new Error('respuesta sin velas');
      return raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], cierre: k[6] }));
    } catch (e) { ultimoError = e; }
  }
  throw new Error('Binance sin datos: ' + (ultimoError && ultimoError.message));
}
async function velasBtc(intervalo = '4h', limite = 100) {
  const orden = cfg.FUENTE_VELAS_BTC === 'binance'
    ? [['binance', velasBtcBinance], ['bitunix', velasBtcBitunix]]
    : [['bitunix', velasBtcBitunix], ['binance', velasBtcBinance]];
  let ultimoError;
  for (const [nombre, fn] of orden) {
    try { const v = validarFrescura(await fn(intervalo, limite), intervalo, true); ultimaFuente.btc = nombre; return v; }
    catch (e) {
      ultimoError = e;
      log(`BTC velas ${intervalo}: fuente ${nombre} falló (${e.message}); probando alterna.`);
    }
  }
  throw new Error('BTC sin velas frescas en Bitunix ni Binance: ' + ultimoError.message);
}
async function precioBtc() {
  const v = await velasBtc('1m', 1);
  return v[v.length - 1].c;
}
async function senalBtc() {
  const todas = await velasBtc('4h', 100);
  const cerradas = todas.filter(c => c.cierre < Date.now());
  const enFormacion = todas[todas.length - 1];
  const i = cerradas.length - 1;
  const c = cerradas[i];
  if (!esVelaRuptura(c.t)) return { senal: null, motivo: 'la última vela cerrada no es de 02:00/06:00 Monterrey' };
  if (Date.now() - c.cierre > 5 * 3600e3) return { senal: null, motivo: 'vela de ruptura vieja, no se opera con datos viejos' };
  const w = cerradas.slice(i - 2, i);
  const hi = Math.max(...w.map(x => x.h)), lo = Math.min(...w.map(x => x.l));
  let dir = null;
  if (c.c > hi && cerradas[i - 1].c <= hi) dir = 'LONG';
  if (c.c < lo && cerradas[i - 1].c >= lo) dir = 'SHORT';
  if (!dir) return { senal: null, motivo: `sin ruptura (rango ${lo.toFixed(0)}-${hi.toFixed(0)}, cierre ${c.c.toFixed(0)})` };
  const atr = atrSeries(cerradas)[i];
  // OJO (bug 2026-12-31): Bitunix NO incluye la vela en formación en sus
  // klines (solo cerradas), Binance sí. Usar siempre la última vela como
  // "en formación" anclaba la entrada a la APERTURA de la vela de ruptura
  // (ej. 51050.7) en vez de a la siguiente (~49625): SL/TP salían corridos
  // y el TP quedaba a ~0.41R del fill real. Solo es vela en formación si
  // abre después de la de ruptura y aún no cierra; si no, la entrada se
  // ancla al cierre de la ruptura (≈ apertura siguiente, igual que EURUSD).
  const hayFormacion = enFormacion && enFormacion.t > c.t && enFormacion.cierre > Date.now();
  const entry = hayFormacion ? enFormacion.o : c.c;
  const slDist = 2 * atr, s = dir === 'LONG' ? 1 : -1;
  return { senal: { instrumento: 'BTCUSDT', dir, entry, sl: entry - s * slDist, tp: entry + s * slDist * TP_R, rango: [lo, hi] } };
}

// ---------- EURUSD ----------
function londresAEpochMs(dt) {
  const [d, h = '00:00:00'] = dt.split(' '); // semanales: solo fecha
  const [y, mo, da] = d.split('-').map(Number);
  const [hh, mi, ss] = h.split(':').map(Number);
  let guess = Date.UTC(y, mo - 1, da, hh, mi, ss || 0);
  for (let k = 0; k < 2; k++) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date(guess));
    const p = Object.fromEntries(parts.map(x => [x.type, Number(x.value)]));
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    guess += Date.UTC(y, mo - 1, da, hh, mi, ss || 0) - asUtc;
  }
  return guess;
}
async function velasEurusdTwelveData(intervalo = '4h', cantidad = 200) {
  const url = 'https://api.twelvedata.com/time_series?symbol=EUR/USD' +
    `&interval=${intervalo}&outputsize=${cantidad}&timezone=UTC&apikey=${cfg.TWELVEDATA_API_KEY}`;
  let ultimoError;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const res = await fetch(url);
      const data = await res.json();
      if (!Array.isArray(data.values) || !data.values.length) {
        throw new Error('TwelveData sin velas: ' + JSON.stringify(data).slice(0, 120));
      }
      return data.values
        .map(v => ({ t: londresAEpochMs(v.datetime), o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
        .sort((a, b) => a.t - b.t);
    } catch (e) { ultimoError = e; if (intento < 3) await sleep(intento * 2000); }
  }
  throw ultimoError;
}
async function velasEurusd(intervalo = '4h', cantidad = 200) {
  const orden = cfg.FUENTE_VELAS_EURUSD === 'twelvedata'
    ? [['twelvedata', velasEurusdTwelveData], ['capital', capital.velas]]
    : [['capital', capital.velas], ['twelvedata', velasEurusdTwelveData]];
  let ultimoError;
  for (const [nombre, fn] of orden) {
    try { const v = validarFrescura(await fn(intervalo, cantidad), intervalo, false); ultimaFuente.eurusd = nombre; return v; }
    catch (e) {
      ultimoError = e;
      log(`EURUSD velas ${intervalo}: fuente ${nombre} falló (${e.message}); probando alterna.`);
    }
  }
  throw new Error('EURUSD sin velas frescas en Capital.com ni TwelveData: ' + ultimoError.message);
}
async function precioEurusd() {
  const v = await velasEurusd('15min', 5);
  return v[v.length - 1].c;
}
async function senalEurusd() {
  const cerradas = (await velasEurusd('4h', 200)).filter(c => c.t + 4 * 3600 * 1000 <= Date.now());
  const i = cerradas.length - 1;
  const c = cerradas[i];
  if (!esVelaRuptura(c.t)) return { senal: null, motivo: 'la última vela cerrada no es de 02:00/06:00 Monterrey' };
  if (Date.now() - (c.t + 4 * 3600e3) > 5 * 3600e3) return { senal: null, motivo: 'vela de ruptura vieja, no se opera con datos viejos' };
  const w = cerradas.slice(i - 2, i);
  const hi = Math.max(...w.map(x => x.h)), lo = Math.min(...w.map(x => x.l));
  const mid = (hi + lo) / 2;
  const atr = atrSeries(cerradas)[i];
  let dir = null, slDist = null;
  if (c.c > hi && cerradas[i - 1].c <= hi) { dir = 'LONG'; slDist = Math.max(c.c - mid, atr); }
  if (c.c < lo && cerradas[i - 1].c >= lo) { dir = 'SHORT'; slDist = Math.max(mid - c.c, atr); }
  if (!dir) return { senal: null, motivo: `sin ruptura (rango ${lo.toFixed(5)}-${hi.toFixed(5)}, cierre ${c.c.toFixed(5)})` };
  const entry = c.c, s = dir === 'LONG' ? 1 : -1; // aprox. apertura siguiente
  return { senal: { instrumento: 'EURUSD', dir, entry, sl: entry - s * slDist, tp: entry + s * slDist * TP_R, rango: [lo, hi] } };
}

// ---------- Tendencia semanal (dirección automática) ----------
// Último cierre semanal cerrado vs EMA20/EMA50 semanal.
// ALCISTA si precio > EMA20 > EMA50; BAJISTA si precio < EMA20 < EMA50; si no, MIXTA.
function emaLast(values, period) {
  const k = 2 / (period + 1); let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
function etiquetaTendencia(closes) {
  const price = closes[closes.length - 1];
  const ema20 = emaLast(closes, 20), ema50 = emaLast(closes, 50);
  const label = price > ema20 && ema20 > ema50 ? 'ALCISTA'
    : price < ema20 && ema20 < ema50 ? 'BAJISTA' : 'MIXTA';
  return { label, timeframe: 'semanal', price, ema20, ema50 };
}
async function tendenciaBtc() {
  const v = await velasBtc('1w', 120);
  return { ...etiquetaTendencia(v.filter(c => c.cierre < Date.now()).map(c => c.c)),
           source: ultimaFuente.btc === 'binance' ? 'Binance BTCUSDT spot' : 'Bitunix BTCUSDT perpetuo' };
}
async function tendenciaEurusd() {
  const v = await velasEurusd('1week', 120);
  const cerradas = v.filter(c => (c.cierre || c.t + 7 * 24 * 3600e3) < Date.now());
  return { ...etiquetaTendencia((cerradas.length >= 60 ? cerradas : v.slice(0, -1)).map(c => c.c)),
           source: ultimaFuente.eurusd === 'capital' ? 'Capital.com EURUSD' : 'TwelveData EUR/USD' };
}

module.exports = { senalBtc, senalEurusd, precioBtc, precioEurusd, velasBtc, velasEurusd, tendenciaBtc, tendenciaEurusd, etiquetaTendencia };
