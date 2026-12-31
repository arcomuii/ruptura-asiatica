# Ruptura asiática 4H

Estrategia de ruptura del rango asiático en temporalidad 4H para **EURUSD** (forex spot) y **BTCUSDT** (spot/perpetuo), con scripts de señal/backtest y un ejecutor automático para servidor propio (Bitunix + Capital.com, demo por defecto).

> ⚠️ Esto **no es recomendación de inversión**. Es un proyecto personal en validación forward. Los resultados de backtest son *in-sample* (la estrategia se eligió mirando esos mismos datos) y no garantizan resultados futuros. Opera solo con dinero que puedas perder.

## La estrategia

- **Rango asiático:** máximo y mínimo de las velas 4H de **18:00 y 22:00** (America/Monterrey).
- **Ruptura:** la vela de **02:00** o la de **06:00** cierra fuera del rango.
- **Entrada:** a la apertura de la vela siguiente (chequeos 06:05 y 10:05 Monterrey).
- **Stop loss:**
  - EURUSD: al punto medio del rango, con mínimo de 1×ATR(14) 4H.
  - BTC: 2×ATR(14) 4H.
- **Take profit:** 1.5R (1.5 veces el riesgo) en ambos.
- **Límites:** máximo 1 operación al día por instrumento, ninguna nueva mientras la anterior siga abierta, cierre forzado a los 7 días.
- **Filtro de dirección automático por tendencia semanal:** cierre semanal vs EMA20/EMA50 semanal por instrumento — **bajista solo SHORT, alcista solo LONG, mixta ambas direcciones**. Reemplaza el filtro manual solo SHORT anterior; en el ejecutor se apaga con `DIRECCION_AUTO=false` y vuelven los interruptores manuales `SOLO_SHORT`/`SOLO_LONG`. Los scripts de señal exponen la tendencia con `--tendencia` y la incluyen en `DATOS_RUPTURA` con `--con-tendencia`.
- EURUSD opera lunes a viernes, con pausas configurables en feriados; BTC opera todos los días.
- **Fuente de velas configurable:** BTC desde el perpetuo de **Bitunix** (klines públicos sin clave, default) o spot de Binance; EURUSD desde **Capital.com** (velas del broker con la sesión de tu `.env`, default) o TwelveData. Si la fuente elegida falla o trae datos viejos, cae a la alterna y lo registra; nunca opera con velas viejas. Ojo: el perpetuo de Bitunix difiere del spot (2026-12-29 cerraba ~$14–28 abajo de Binance) y la alineación 4H de Capital.com está pendiente de validar en demo.

## Backtest (lectura honesta)

| Instrumento | Periodo | Operaciones | Resultado | Profit factor | Drawdown máx. |
|---|---|---|---|---|---|
| EURUSD 4H (Dukascopy, costo 1 pip) | 2022-12-19 a 2026-12-17 | 503 (~10.5/mes) | +33.05R | 1.12 | −20.93R |
| BTCUSDT spot 4H (Binance, 0.05%/lado) | 2022-12-19 a 2026-12-21 | 426 (~9/mes) | +35.92R | 1.16 | −14.60R |

Ambos positivos en entrenamiento y en el último año de validación, pero con profit factor delgado, drawdowns grandes y años perdedores dentro del periodo (EURUSD perdió −14.81R en 2024; BTC −10.12R en 2023 y su resultado lo carga 2024). En el perpetuo de BTC las mismas reglas rindieron menos (+26.77R, último año negativo, sin contar funding). Conclusión: **candidata para validación en demo/forward, no una ventaja probada.**

## Estructura del repo

```
senales/        Scripts de señal y backtest (velas Bitunix/Capital.com, respaldo Binance/TwelveData)
servidor/       Ejecutor automático para tu servidor (pm2, demo por defecto)
herramientas/   Calculadora de riesgo (riesgo / posición / margen separados)
```

## Uso rápido

### Señales

```bash
node senales/btcusdt-asian-breakout-4h.js     # imprime ENTRADA o "Sin ruptura valida"
node senales/eurusd-asian-breakout-4h.js
```

### Ejecutor en tu servidor (pm2)

```bash
cd servidor
ls -a                       # .env.example es archivo oculto (empieza con punto): no sale con ls normal
cp .env.example .env        # llena tus claves SOLO en tu servidor; el .env real nunca va al repo
node asiatico-auto.js --simular
pm2 start ecosystem.config.js
pm2 save && pm2 startup
```

Detalle completo en [`servidor/README.md`](servidor/README.md).

## Configuración (`.env`)

| Variable | Default | Qué hace |
|---|---|---|
| `MODO` | `demo` | `demo` = Capital.com demo y Bitunix simulado; `real` = dinero real |
| `DIRECCION_AUTO` | `true` | Dirección por tendencia semanal (bajista SHORT, alcista LONG, mixta ambas) |
| `SOLO_SHORT` / `SOLO_LONG` | `true` / `false` | Dirección manual con `DIRECCION_AUTO=false`; ambos `true` bloquea el arranque |
| `APALANCAMIENTO` | `5` | Margen aislado en Bitunix |
| `RIESGO_USD` | `0.90` | Pérdida si toca el SL; cantidad = riesgo ÷ distancia al SL (respaldo si `RIESGO_PCT` no lee el saldo) |
| `RIESGO_PCT` | `0.7` | Interés compuesto controlado: riesgo = % del capital real del broker, recalculado al arrancar, antes de abrir y tras cada cierre; candado = riesgo × `RIESGO_MAX_FACTOR` (1.67), techo duro 1% del capital. Vacío = valores fijos |
| `PAUSAS_EURUSD` | `2026-12-31,2027-01-01` | Fechas sin buscar entrada EURUSD (BTC sigue diario) |
| `FUENTE_VELAS_BTC` | `bitunix` | `bitunix` (perpetuo, sin clave) o `binance` (spot); respaldo automático |
| `FUENTE_VELAS_EURUSD` | `capital` | `capital` (broker, sesión de `.env`) o `twelvedata`; sin credenciales cae a TwelveData |

Las claves de API viven únicamente en el `.env` de tu servidor: nunca en el código, nunca en este repo. Usa claves solo-trading sin permiso de retiro donde el broker lo permita.

## Seguridad

- Sin credenciales en el repo; `.gitignore` excluye `.env`, estados, logs y datos.
- Guardas del ejecutor: sin credenciales no opera, máximo 1 operación/día, verifica posición abierta, re-verifica el precio antes de enviar, verifica que el TP esté a 1.5R y el SL del lado correcto (si no cuadra, no abre) y bloquea si el mínimo del broker obligaría a arriesgar más de lo configurado.

## Novedades (2026-12-30)

- **Interés compuesto controlado** en el ejecutor: con `RIESGO_PCT=0.7`, tras cada cierre (y al arrancar / antes de abrir) el riesgo se recalcula según el saldo real de Bitunix/Capital.com. Ejemplo: capital $125.37 → riesgo $0.88, candado $1.47. Techo duro 1% del capital, piso $0.30, y si el saldo no se puede leer usa el último valor conocido o los fijos de `.env`.

## Novedades (2026-12-29)

- Filtro de dirección automático por tendencia semanal en señales y ejecutor (antes solo SHORT manual).
- Velas desde Bitunix (BTC perpetuo) y Capital.com (EURUSD) como fuentes configurables, con respaldo Binance/TwelveData.
- Los videos de ruptura/resultado para redes se generan aparte y no forman parte de este repo.
