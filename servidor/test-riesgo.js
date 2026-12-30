#!/usr/bin/env node
// Pruebas del interés compuesto controlado (src/riesgo.js) en simulación.
// Uso: RIESGO_PCT=0.7 node test-riesgo.js
// No envía órdenes ni necesita claves: el saldo se simula.
process.env.RIESGO_PCT = process.env.RIESGO_PCT || '0.7';
process.env.RIESGO_USD = process.env.RIESGO_USD || '0.90';
process.env.RIESGO_MAX_USD = process.env.RIESGO_MAX_USD || '1.5';
process.env.MONTO_POSICION_USD = process.env.MONTO_POSICION_USD || '50';
const assert = require('assert');
const { calcularDesdeCapital, recalcular } = require('./src/riesgo');
const { calcularTamano } = require('./src/comun');

(async () => {
  // 1) Ejemplo Mago: capital Bitunix 125.37, 0.7% -> $0.88, candado x1.67 -> $1.47
  let v = calcularDesdeCapital(125.37);
  assert.strictEqual(v.riesgoUsd, 0.88, `riesgo ${v.riesgoUsd}`);
  assert.strictEqual(v.riesgoMaxUsd, 1.47, `candado ${v.riesgoMaxUsd}`);
  console.log(`OK capital 125.37 -> riesgo $${v.riesgoUsd}, candado $${v.riesgoMaxUsd}`);

  // 2) Cierre con ganancia (TP 1.5R de $0.88 = +$1.32): capital 126.69 -> riesgo sube
  const est = {};
  v = await recalcular('bitunix', est, async () => 125.37, 'arranque');
  assert.strictEqual(v.riesgoUsd, 0.88);
  v = await recalcular('bitunix', est, async () => 126.69, 'cierre');
  assert.strictEqual(v.riesgoUsd, 0.89, `tras TP riesgo ${v.riesgoUsd}`);
  console.log(`OK cierre TP: capital 126.69 -> riesgo $${v.riesgoUsd}, candado $${v.riesgoMaxUsd}`);

  // 3) Cierre con pérdida (SL -$0.89): capital 125.80 -> riesgo baja
  v = await recalcular('bitunix', est, async () => 125.80, 'cierre');
  assert.strictEqual(v.riesgoUsd, 0.88);
  v = await recalcular('bitunix', est, async () => 100, 'cierre');
  assert.strictEqual(v.riesgoUsd, 0.70);
  console.log(`OK cierre SL: capital 100 -> riesgo $${v.riesgoUsd}, candado $${v.riesgoMaxUsd}`);

  // 4) Saldo ilegible: último conocido; sin previo: fijos de .env
  v = await recalcular('bitunix', est, async () => { throw new Error('sin claves'); }, 'cierre');
  assert.strictEqual(v.riesgoUsd, 0.70);
  assert.strictEqual(v.fuente, 'último conocido');
  v = await recalcular('capital', {}, async () => null, 'arranque');
  assert.strictEqual(v.riesgoUsd, 0.90);
  assert.strictEqual(v.riesgoMaxUsd, 1.5);
  assert.strictEqual(v.fuente, 'fijos de .env');
  console.log('OK saldo ilegible: último conocido / fijos, sin tronar');

  // 5) Techo duro 1%: aunque RIESGO_PCT=2, nunca más del 1% del capital
  v = calcularDesdeCapital(125.37, { pct: 2 });
  assert.ok(v.riesgoUsd <= 1.25, `techo ${v.riesgoUsd}`);
  // 6) Piso $0.30, pero el techo gana si el capital es muy chico
  v = calcularDesdeCapital(30); // 0.7% = 0.21 -> piso 0.30 (= techo 1%)
  assert.strictEqual(v.riesgoUsd, 0.30);
  v = calcularDesdeCapital(20); // techo 1% = 0.20 < piso: no se sube al piso, queda 0.7%
  assert.strictEqual(v.riesgoUsd, 0.14);
  console.log('OK techo 1% y piso $0.30 respetados');

  // 7) Tamaño con valores recalculados + candado con mínimo de Capital.com:
  // EURUSD stop 80 pips: riesgo $0.88 da 110 unidades; stop 120 pips da 73
  // (< mínimo 100) pero el mínimo arriesga $1.20 <= candado $1.47: abre con 100.
  let size = calcularTamano({ broker: 'capital', entry: 1.06, sl: 1.072,
    riesgoUsd: 0.88, riesgoMaxUsd: 1.47, montoPosicionUsd: 50 });
  assert.strictEqual(size.qty, 100);
  assert.ok(Math.abs(size.riesgoReal - 1.20) < 1e-9);
  // Stop 160 pips: el mínimo arriesga $1.60 > candado $1.47: bloquea.
  assert.throws(() => calcularTamano({ broker: 'capital', entry: 1.06, sl: 1.076,
    riesgoUsd: 0.88, riesgoMaxUsd: 1.47, montoPosicionUsd: 50 }), /Bloqueado/);
  console.log('OK candado: mínimo del broker permitido hasta el candado, bloqueado arriba');

  console.log('\nTodas las pruebas de riesgo compuesto pasaron.');
})().catch(e => { console.error('FALLO:', e.message); process.exit(1); });
