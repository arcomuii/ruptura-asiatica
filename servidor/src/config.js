// Configuración desde .env (junto a la raíz del paquete). Sin dependencias.
const fs = require('fs');
const path = require('path');
const RAIZ = path.join(__dirname, '..');

(function cargarEnv() {
  for (const nombre of ['.env', '.env.local']) {
    try {
      for (const linea of fs.readFileSync(path.join(RAIZ, nombre), 'utf8').split('\n')) {
        const m = linea.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    } catch {}
  }
})();

const num = (k, def) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : def; };
const si = (k, def) => {
  const v = String(process.env[k] || '').toLowerCase();
  if (['si', 'sí', 'true', '1'].includes(v)) return true;
  if (['no', 'false', '0'].includes(v)) return false;
  return def;
};

const MODO = String(process.env.MODO || 'demo').toLowerCase() === 'real' ? 'real' : 'demo';

// --- Dirección manual: SOLO_SHORT / SOLO_LONG (fuente de verdad) ---
//   SOLO_SHORT=true  SOLO_LONG=false -> solo SHORT (default)
//   SOLO_SHORT=false SOLO_LONG=true  -> solo LONG
//   SOLO_SHORT=false SOLO_LONG=false -> ambas
//   ambos true -> ERROR al arrancar, no opera (configuración contradictoria)
// Compatibilidad: si ninguno de los dos interruptores está en .env, se usa
// DIRECCION=SHORT|LONG|AMBAS (formato anterior). Si están los interruptores,
// mandan ellos y DIRECCION se ignora.
function interruptor(k) {
  if (!(k in process.env) || String(process.env[k]).trim() === '') return null;
  const v = String(process.env[k]).trim().toLowerCase();
  if (['true', 'si', 'sí', '1'].includes(v)) return true;
  if (['false', 'no', '0'].includes(v)) return false;
  throw new Error(`Configuración inválida: ${k}=${process.env[k]}. Usa true o false. No se opera.`);
}
const swShort = interruptor('SOLO_SHORT');
const swLong = interruptor('SOLO_LONG');
let DIRECCION, SOLO_SHORT, SOLO_LONG, DIRECCION_FUENTE;
if (swShort !== null || swLong !== null) {
  SOLO_SHORT = swShort === true;
  SOLO_LONG = swLong === true;
  if (SOLO_SHORT && SOLO_LONG) {
    throw new Error('Configuración contradictoria: SOLO_SHORT=true y SOLO_LONG=true a la vez. ' +
      'Deja uno en true y el otro en false (o ambos en false para ambas direcciones). No se opera.');
  }
  DIRECCION = SOLO_SHORT ? 'SHORT' : SOLO_LONG ? 'LONG' : 'AMBAS';
  DIRECCION_FUENTE = 'SOLO_SHORT/SOLO_LONG';
  if (process.env.DIRECCION) {
    console.error(`Aviso: DIRECCION=${process.env.DIRECCION} se ignora; mandan SOLO_SHORT=${SOLO_SHORT} y SOLO_LONG=${SOLO_LONG}.`);
  }
} else {
  DIRECCION = ['SHORT', 'LONG', 'AMBAS'].includes(String(process.env.DIRECCION || '').toUpperCase())
    ? String(process.env.DIRECCION).toUpperCase() : 'SHORT';
  SOLO_SHORT = DIRECCION === 'SHORT';
  SOLO_LONG = DIRECCION === 'LONG';
  DIRECCION_FUENTE = process.env.DIRECCION ? 'DIRECCION (formato anterior)' : 'default';
}
// ¿La dirección de una señal está permitida? Aplica igual a Bitunix y Capital.com.
const permiteDireccion = dir => DIRECCION === 'AMBAS' || dir === DIRECCION;

// --- Dirección AUTOMÁTICA por tendencia semanal (default) ---
// DIRECCION_AUTO=true: la dirección permitida sale de la tendencia semanal
// de cada instrumento (cierre semanal vs EMA20/EMA50 semanal):
//   BAJISTA -> solo SHORT | ALCISTA -> solo LONG | MIXTA -> ambas.
// DIRECCION_AUTO=false: mandan los interruptores manuales SOLO_SHORT/SOLO_LONG.
const DIRECCION_AUTO = si('DIRECCION_AUTO', true);

// --- Fuente de velas ---
// FUENTE_VELAS_BTC=bitunix (default, perpetuo BTCUSDT, endpoint público sin
// clave) | binance (spot). FUENTE_VELAS_EURUSD=capital (default, velas del
// propio broker con la sesión de .env; sin credenciales o si falla, cae a
// TwelveData) | twelvedata. Si la fuente elegida falla o trae datos viejos,
// se usa la alterna y se registra en el log; nunca se opera con velas viejas.
function fuenteVelas(k, opciones, def) {
  const v = String(process.env[k] || def).trim().toLowerCase();
  if (!opciones.includes(v)) {
    throw new Error(`Configuración inválida: ${k}=${process.env[k]}. Usa ${opciones.join(' o ')}. No se opera.`);
  }
  return v;
}
const FUENTE_VELAS_BTC = fuenteVelas('FUENTE_VELAS_BTC', ['bitunix', 'binance'], 'bitunix');
const FUENTE_VELAS_EURUSD = fuenteVelas('FUENTE_VELAS_EURUSD', ['capital', 'twelvedata'], 'capital');
const permiteDireccionAuto = (dir, tendencia) =>
  tendencia === 'MIXTA' || (tendencia === 'BAJISTA' && dir === 'SHORT') ||
  (tendencia === 'ALCISTA' && dir === 'LONG');

// --- Pausas EURUSD (feriados / fin de año) ---
// PAUSAS_EURUSD=2026-12-31,2027-01-01  (fechas America/Monterrey, separadas por coma)
// Esos días no se busca entrada EURUSD (BTC sigue diario). Si la variable no
// está en .env, se usan las pausas de fin de año ya decididas; déjala vacía
// (PAUSAS_EURUSD=) para no pausar ningún día.
const PAUSAS_EURUSD = (() => {
  const bruto = 'PAUSAS_EURUSD' in process.env ? process.env.PAUSAS_EURUSD : '2026-12-31,2027-01-01';
  const fechas = String(bruto).split(',').map(s => s.trim()).filter(Boolean);
  for (const f of fechas) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) {
      throw new Error(`Configuración inválida: PAUSAS_EURUSD contiene "${f}". Usa fechas YYYY-MM-DD separadas por coma. No se opera.`);
    }
  }
  return fechas;
})();

// --- Interés compuesto controlado (riesgo según capital real) ---
// RIESGO_PCT definido -> manda sobre RIESGO_USD fijo: en cada arranque, antes
// de abrir y tras cada cierre se lee el saldo real del broker y se recalcula
//   RIESGO_USD = capital × RIESGO_PCT%  (ej. 125.37 × 0.7% = $0.88)
//   RIESGO_MAX_USD = RIESGO_USD × RIESGO_MAX_FACTOR (default 1.67, la razón
//   1.5/0.90 de la configuración base; ej. 0.88 × 1.67 = $1.47)
// Guardas: piso RIESGO_MIN_USD (default $0.30) y techo duro RIESGO_TECHO_PCT
// (default 1% del capital): nunca más del techo por operación, aunque
// RIESGO_PCT diga otra cosa; el techo gana incluso sobre el piso.
// MONTO_POSICION_PCT (opcional): si está definido, MONTO_POSICION_USD también
// se recalcula como % del capital; si no, queda el fijo.
// Sin RIESGO_PCT en .env (o vacío), comportamiento anterior: valores fijos.
function pctOpcional(k, max) {
  if (!(k in process.env) || String(process.env[k]).trim() === '') return null;
  const v = Number(process.env[k]);
  if (!Number.isFinite(v) || v <= 0 || v > max) {
    throw new Error(`Configuración inválida: ${k}=${process.env[k]}. Usa un porcentaje entre 0 y ${max} (ej. 0.7). No se opera.`);
  }
  return v;
}
const RIESGO_PCT = pctOpcional('RIESGO_PCT', 5);
const MONTO_POSICION_PCT = pctOpcional('MONTO_POSICION_PCT', 200);
const RIESGO_MAX_FACTOR = num('RIESGO_MAX_FACTOR', 1.67);
const RIESGO_MIN_USD = num('RIESGO_MIN_USD', 0.30);
const RIESGO_TECHO_PCT = (() => {
  const v = pctOpcional('RIESGO_TECHO_PCT', 5);
  return v === null ? 1 : v;
})();

module.exports = {
  RAIZ,
  MODO,                                   // demo (default) | real
  DIRECCION,                              // SHORT (default) | LONG | AMBAS (resuelta)
  SOLO_SHORT,                             // interruptor manual en .env
  SOLO_LONG,                              // interruptor manual en .env
  DIRECCION_FUENTE,                       // de dónde salió la dirección
  permiteDireccion,                       // filtro manual de dirección
  DIRECCION_AUTO,                         // true = dirección por tendencia semanal
  FUENTE_VELAS_BTC,                       // bitunix (default) | binance
  FUENTE_VELAS_EURUSD,                    // capital (default) | twelvedata
  permiteDireccionAuto,                   // filtro automático (dir, tendencia)
  PAUSAS_EURUSD,                          // fechas YYYY-MM-DD sin entrada EURUSD
  APALANCAMIENTO: Math.round(num('APALANCAMIENTO', 5)),
  MONTO_MODO: String(process.env.MONTO_MODO || 'riesgo').toLowerCase() === 'posicion' ? 'posicion' : 'riesgo',
  RIESGO_USD: num('RIESGO_USD', 0.65),    // pérdida si toca el SL
  MONTO_POSICION_USD: num('MONTO_POSICION_USD', 25),
  RIESGO_MAX_USD: num('RIESGO_MAX_USD', 1.30), // tope en modo posicion / bloqueo por mínimo
  RIESGO_PCT,                             // % del capital por operación (null = fijo)
  RIESGO_MAX_FACTOR,                      // candado = riesgo × factor (default 1.67)
  RIESGO_MIN_USD,                         // piso del riesgo recalculado (default 0.30)
  RIESGO_TECHO_PCT,                       // techo duro % capital (default 1)
  MONTO_POSICION_PCT,                     // % capital para posición (null = fijo)
  ACTIVAR_BITUNIX: si('ACTIVAR_BITUNIX', true),
  ACTIVAR_CAPITAL: si('ACTIVAR_CAPITAL', true),
  CAPITAL_MIN_UNIDADES: Math.round(num('CAPITAL_MIN_UNIDADES', 100)),
  TWELVEDATA_API_KEY: process.env.TWELVEDATA_API_KEY || 'demo',
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
  TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID || '',
  BITUNIX_API_KEY: process.env.BITUNIX_API_KEY || '',
  BITUNIX_API_SECRET: process.env.BITUNIX_API_SECRET || '',
  CAPITAL_API_KEY: process.env.CAPITAL_API_KEY || '',
  CAPITAL_IDENTIFIER: process.env.CAPITAL_IDENTIFIER || '',
  CAPITAL_PASSWORD: process.env.CAPITAL_PASSWORD || '',
};
