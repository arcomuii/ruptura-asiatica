// Detección de la ruptura asiática 4H (misma lógica de los scripts probados).
// BTC: velas Binance BTCUSDT spot. EURUSD: TwelveData EUR/USD.
const cfg = require('./config');
const { atrSeries, horaMty, sleep } = require('./comun');
const TP_R = 1.5;

function esVelaRuptura(tMs) { const { h } = horaMty(tMs); return h >= 2 && h < 7; } // 02:00 o 06:00 Monterrey

// ---------- BTC ----------
async function velasBtc(intervalo = '4h', limite = 100) {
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
  const w = cerradas.slice(i - 2, i);
  const hi = Math.max(...w.map(x => x.h)), lo = Math.min(...w.map(x => x.l));
  let dir = null;
  if (c.c > hi && cerradas[i - 1].c <= hi) dir = 'LONG';
  if (c.c < lo && cerradas[i - 1].c >= lo) dir = 'SHORT';
  if (!dir) return { senal: null, motivo: `sin ruptura (rango ${lo.toFixed(0)}-${hi.toFixed(0)}, cierre ${c.c.toFixed(0)})` };
  const atr = atrSeries(cerradas)[i];
  const entry = enFormacion.o, slDist = 2 * atr, s = dir === 'LONG' ? 1 : -1;
  return { senal: { instrumento: 'BTCUSDT', dir, entry, sl: entry - s * slDist, tp: entry + s * slDist * TP_R, rango: [lo, hi] } };
}

// ---------- EURUSD ----------
function londresAEpochMs(dt) {
  const [d, h] = dt.split(' ');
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
async function velasEurusd(intervalo = '4h', cantidad = 200) {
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
async function precioEurusd() {
  const v = await velasEurusd('15min', 5);
  return v[v.length - 1].c;
}
async function senalEurusd() {
  const cerradas = (await velasEurusd('4h', 200)).filter(c => c.t + 4 * 3600 * 1000 <= Date.now());
  const i = cerradas.length - 1;
  const c = cerradas[i];
  if (!esVelaRuptura(c.t)) return { senal: null, motivo: 'la última vela cerrada no es de 02:00/06:00 Monterrey' };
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
  return { ...etiquetaTendencia(v.filter(c => c.cierre < Date.now()).map(c => c.c)), source: 'Binance BTCUSDT spot' };
}
async function tendenciaEurusd() {
  const v = await velasEurusd('1week', 120);
  return { ...etiquetaTendencia(v.slice(0, -1).map(c => c.c)), source: 'TwelveData EUR/USD' };
}

module.exports = { senalBtc, senalEurusd, precioBtc, precioEurusd, velasBtc, velasEurusd, tendenciaBtc, tendenciaEurusd, etiquetaTendencia };
