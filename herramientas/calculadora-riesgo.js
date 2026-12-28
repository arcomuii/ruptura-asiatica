#!/usr/bin/env node
// Calculadora de tamaño de posición — Mago
// Uso:
//   node calculadora-riesgo.js <entrada> <stopLoss> [apalancamiento] [riesgoUSD] [capitalUSD]
// Ejemplos:
//   node calculadora-riesgo.js 46481 45000 10          -> riesgo $0.65 (0.5% de $130), 10x
//   node calculadora-riesgo.js 1.06940 1.06540 10 0.65 -> EURUSD, SL a 40 pips
//   node calculadora-riesgo.js 46481 45000 5 1.30      -> riesgo $1.30 (1% de $130), 5x
// No opera nada: solo hace la cuenta. El apalancamiento NO cambia la pérdida,
// solo el margen apartado y la distancia a la liquidación.

const [entryS, slS, levS = '10', riskS = '0.65', capitalS = '130'] = process.argv.slice(2);
const entry = parseFloat(entryS), sl = parseFloat(slS);
const lev = parseFloat(levS), risk = parseFloat(riskS), capital = parseFloat(capitalS);

if (!entry || !sl || entry === sl || !(lev > 0) || !(risk > 0)) {
  console.log('Uso: node calculadora-riesgo.js <entrada> <stopLoss> [apalancamiento=10] [riesgoUSD=0.65] [capitalUSD=130]');
  process.exit(1);
}

const dir = entry > sl ? 'LONG' : 'SHORT';
const dist = Math.abs(entry - sl);
const distPct = (dist / entry) * 100;
const qty = risk / dist;                 // unidades del activo
const position = qty * entry;            // tamaño total de la posición en USD
const margin = position / lev;           // margen apartado
const fmt = (n, d = 2) => n.toLocaleString('es-MX', { minimumFractionDigits: d, maximumFractionDigits: d });

console.log(`\n${dir}  entrada ${entry}  SL ${sl}  (distancia ${distPct.toFixed(2)}%${entry < 10 ? `, ${(dist * 10000).toFixed(1)} pips` : ''})`);
console.log(`Capital $${fmt(capital)} · riesgo $${fmt(risk)} (${((risk / capital) * 100).toFixed(2)}%) · apalancamiento ${lev}x`);
console.log('─'.repeat(52));
console.log(`1) Si toca el SL pierdes:      $${fmt(risk)}   <- esto lo fija el riesgo, no el apalancamiento`);
console.log(`2) Cantidad a comprar/vender:  ${qty.toFixed(entry < 10 ? 0 : 6)} unidades${entry < 10 ? `  (~${(qty / 100000).toFixed(3)} lotes estándar)` : ''}`);
console.log(`3) Tamaño total de posición:   $${fmt(position)}`);
console.log(`4) Margen que te apartan:      $${fmt(margin)}   <- esto sí lo cambia el apalancamiento`);
console.log('─'.repeat(52));
for (const r of [1.5, 2, 3]) {
  const tp = dir === 'LONG' ? entry + dist * r : entry - dist * r;
  console.log(`   TP a ${r}R: ${tp.toFixed(entry < 10 ? 5 : 2)}  ->  +$${fmt(risk * r)} si llega`);
}
if (entry < 10 && qty / 100000 < 0.01) console.log(`\n⚠ Queda debajo del lote mínimo típico (0.01): con 0.01 lotes el riesgo real sería $${fmt(1000 * dist)}, no $${fmt(risk)}. Revisa si tu broker permite micro-lotes menores.`);
if (margin > capital * 0.25) console.log(`\n⚠ El margen ($${fmt(margin)}) es más del 25% de tu capital: SL muy cerca o apalancamiento bajo para este riesgo.`);
if (risk > capital * 0.01) console.log(`\n⚠ Riesgo mayor al 1% del capital. Tu regla: $0.65 validando, $1.30 máximo en una sola estrategia validada.`);
console.log('\nRecuerda: máximo ~$2.60 de riesgo total abierto entre todas tus posiciones.');
