#!/usr/bin/env node
/*
 * Genera el video vertical de Threads para una ruptura asiática 4H,
 * con las velas reales de la ruptura y los datos exactos del escaneo.
 * Uso:
 * node threads-ruptura-video.js --instrument BTC --direction SHORT \
 *   --entry 46677.58 --sl 48931.98 --tp 43295.98 \
 *   --datos '{"rangeHigh":47497,"rangeLow":46937,"breakClose":46690,"breakTime":"06:00","candles":[{"label":"22:00","o":1,"h":2,"l":0,"c":1},{"label":"02:00","o":1,"h":2,"l":0,"c":1},{"label":"06:00","o":1,"h":2,"l":0,"c":0}]}' \
 *   --out ~/workspace/threads-videos/btc-2026-12-29-short.mp4 \
 *   --cover ~/workspace/threads-videos/btc-2026-12-29-short-cover.jpg
 * --datos es la línea DATOS_RUPTURA que imprimen los escaneos
 * (btcusdt-asian-breakout-4h.js / eurusd-asian-breakout-4h.js).
 * Opcional: --ejemplo  (marca EJEMPLO - NO PUBLICAR)
 * Imprime JSON con video, cover, duración y dimensiones. No publica nada.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function args() {
  const a = {};
  for (let i = 2; i < process.argv.length; i++) {
    const k = process.argv[i];
    if (k === '--ejemplo') a.ejemplo = true;
    else if (k.startsWith('--')) a[k.slice(2)] = process.argv[++i];
  }
  return a;
}
const a = args();
const instrument = String(a.instrument || '').toUpperCase();
const direction = String(a.direction || '').toUpperCase();
const entry = Number(a.entry), sl = Number(a.sl), tp = Number(a.tp);
if (!['BTC', 'EURUSD'].includes(instrument)) throw new Error('instrument debe ser BTC o EURUSD');
if (!['SHORT', 'LONG'].includes(direction)) throw new Error('direction debe ser SHORT o LONG');
if (![entry, sl, tp].every(Number.isFinite)) throw new Error('entry, sl y tp deben ser números');
if (direction === 'SHORT' && !(sl > entry && entry > tp)) throw new Error('SHORT inválido: se requiere SL > entrada > TP');
if (direction === 'LONG' && !(tp > entry && entry > sl)) throw new Error('LONG inválido: se requiere TP > entrada > SL');
let datos = null;
if (a.datos) {
  datos = JSON.parse(a.datos);
  const okNum = v => Number.isFinite(Number(v));
  if (!okNum(datos.rangeHigh) || !okNum(datos.rangeLow) || !okNum(datos.breakClose) ||
      !Array.isArray(datos.candles) || datos.candles.length < 3 ||
      !datos.candles.every(c => [c.o, c.h, c.l, c.c].every(okNum))) {
    throw new Error('--datos inválido: faltan rango, cierre o velas OHLC');
  }
  datos.candles = datos.candles.slice(-3).map(c => ({
    label: String(c.label || ''), o: +c.o, h: +c.h, l: +c.l, c: +c.c,
  }));
  datos.rangeHigh = +datos.rangeHigh; datos.rangeLow = +datos.rangeLow;
  datos.breakClose = +datos.breakClose; datos.breakTime = String(datos.breakTime || '');
}
const expand = p => p.replace(/^~(?=\/)/, os.homedir());
const out = path.resolve(expand(a.out || `~/workspace/threads-videos/${instrument.toLowerCase()}-${direction.toLowerCase()}.mp4`));
const cover = path.resolve(expand(a.cover || out.replace(/\.mp4$/i, '-cover.jpg')));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(path.dirname(cover), { recursive: true });

const py = String.raw`
import json, math, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont
cfg=json.loads(sys.argv[1]); W,H,FPS,DUR=1080,1920,24,6
B="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"; R="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
def font(s,b=True): return ImageFont.truetype(B if b else R,s)
btc=cfg["instrument"]=="BTC"
def fmt(v): return f"{v:,.2f}" if btc else f"{v:.5f}"
short=cfg["direction"]=="SHORT"; accent=(255,77,94) if short else (45,220,150)
green=(45,220,150); red=(255,77,94); ink=(245,248,252); mut=(155,180,205)
datos=cfg.get("datos")
def chart(d):
    # panel de velas reales: 2 del rango + vela de ruptura
    x0,x1,y0,y1=96,984,556,1096
    d.rounded_rectangle([x0,y0,x1,y1],radius=28,fill=(10,18,30,255),outline=(255,255,255,36),width=2)
    if not datos:
        d.text((x0+36,y0+36),"Sin datos de velas",font=font(40),fill=mut); return
    cs=datos["candles"]; hi=datos["rangeHigh"]; lo=datos["rangeLow"]
    top=max([c["h"] for c in cs]+[hi]); bot=min([c["l"] for c in cs]+[lo])
    pad=(top-bot)*0.14 or 1; top+=pad; bot-=pad
    py0,py1=y0+86,y1-92
    def Y(v): return py1-(v-bot)/(top-bot)*(py1-py0)
    # banda del rango asiático
    d.rectangle([x0+24,Y(hi),x1-24,Y(lo)],fill=(90,200,255,26))
    for v,lab in [(hi,"MÁX RANGO"),(lo,"MÍN RANGO")]:
        yy=Y(v)
        for x in range(x0+24,x1-24,26): d.line([(x,yy),(min(x+15,x1-24),yy)],fill=(90,200,255,220),width=4)
        txt=f"{lab} {fmt(v)}"; f=font(32); tw=d.textlength(txt,font=f)
        lx=x1-36-tw if lab.startswith("MÁX") else x0+24
        ly=yy-52 if lab.startswith("MÁX") else yy+8
        d.rounded_rectangle([lx,ly,lx+tw+12,ly+46],radius=10,fill=(10,18,30,230))
        d.text((lx+6,ly+4),txt,font=f,fill=(140,215,255))
    slot=(x1-x0-120)/3; bw=118
    for i,c in enumerate(cs):
        cx=x0+60+slot*i+slot/2; col=green if c["c"]>=c["o"] else red
        if i==2: col=accent
        d.line([(cx,Y(c["h"])),(cx,Y(c["l"]))],fill=col,width=8)
        ya,yb=Y(max(c["o"],c["c"])),Y(min(c["o"],c["c"]))
        if yb-ya<10: yb=ya+10
        d.rounded_rectangle([cx-bw/2,ya,cx+bw/2,yb],radius=10,fill=col)
        lab=c["label"]+(" RUPTURA" if i==2 else "")
        f=font(34); tw=d.textlength(lab,font=f)
        d.text((cx-tw/2,y1-64),lab,font=f,fill=accent if i==2 else mut)
    # flecha de ruptura en el cierre de la última vela
    cx=x0+60+slot*2+slot/2; cy=Y(datos["breakClose"]); s=1 if short else -1
    ax,ay=cx+118,cy-96*s
    d.line([(ax,ay),(cx+66,cy-14*s)],fill=accent,width=10)
    d.polygon([(cx+52,cy+16*s),(cx+96,cy-34*s),(cx+40,cy-40*s)],fill=accent)
    d.text((x0+36,y0+26),"VELAS 4H · RANGO ASIÁTICO",font=font(34),fill=mut)
def base():
    im=Image.new("RGB",(W,H),(7,12,20)); d=ImageDraw.Draw(im,"RGBA")
    for x in range(0,W,90): d.line([(x,0),(x,H)],fill=(255,255,255,14),width=1)
    for y in range(0,H,90): d.line([(0,y),(W,y)],fill=(255,255,255,14),width=1)
    d.rounded_rectangle([64,64,1016,1856],radius=42,outline=(255,255,255,36),width=2)
    d.text((96,104),"PLAN ASIÁTICO · 4H",font=font(36),fill=mut)
    d.text((96,160),cfg["instrument"],font=font(118 if btc else 92),fill=ink)
    label=cfg["direction"]+"  "+("▼" if short else "▲")
    d.rounded_rectangle([640,176,984,286],radius=28,fill=accent)
    f=font(64); tw=d.textlength(label,font=f)
    d.text((812-tw/2,196),label,font=f,fill=(10,14,20))
    d.text((96,318),"Ruptura asiática",font=font(58),fill=(225,235,245))
    if datos:
        hi,lo,bc=datos["rangeHigh"],datos["rangeLow"],datos["breakClose"]
        dist=abs(bc-(lo if short else hi)); pct=dist/bc*100
        dist_txt=chr(36)+f"{dist:,.2f}" if btc else f"{dist/0.0001:.1f} pips"
        rows=[("RANGO",f"{fmt(lo)} – {fmt(hi)}"),
              (f"CIERRE {datos['breakTime']}",fmt(bc)),
              ("DISTANCIA",f"{dist_txt} · {pct:.2f}%")]
        for i,(k,v) in enumerate(rows):
            y=1132+i*104
            d.rounded_rectangle([96,y,984,y+88],radius=22,fill=(16,27,42,255),outline=(90,200,255,120),width=2)
            d.text((128,y+28),k,font=font(30),fill=(140,215,255))
            f=font(42); tw=d.textlength(v,font=f)
            d.text((952-tw,y+22),v,font=f,fill=ink)
    chart(d)
    return im
BASE=base()
levels=[("ENTRADA",cfg["entry"],ink),("STOP LOSS",cfg["sl"],red),("TAKE PROFIT · 1.5R",cfg["tp"],green)]
def frame(t):
    im=BASE.copy(); d=ImageDraw.Draw(im,"RGBA")
    for i,(name,val,col) in enumerate(levels):
        p=max(0,min(1,(t-0.7-i*0.55)/0.55)); ease=1-(1-p)**3
        y=1450+i*112+int((1-ease)*60); alpha=int(255*ease)
        d.rounded_rectangle([96,y,984,y+102],radius=24,fill=(16,27,42,alpha),outline=(*col,alpha),width=3)
        d.text((128,y+32),name,font=font(32),fill=(*col,alpha))
        txt=fmt(val); f=font(56); tw=d.textlength(txt,font=f)
        d.text((952-tw,y+22),txt,font=f,fill=(*ink,alpha))
    if t>2.7:
        p=min(1,(t-2.7)/0.6); al=int(255*p)
        d.text((96,1796),"@magodotnet",font=font(36),fill=(*mut,al))
        txt="No es recomendación de inversión."; f=font(32,False); tw=d.textlength(txt,font=f)
        d.text((984-tw,1800),txt,font=f,fill=(180,195,212,al))
    if cfg.get("ejemplo"):
        d.rounded_rectangle([590,96,984,168],radius=22,fill=(255,193,7))
        d.text((640,112),"EJEMPLO",font=font(44),fill=(10,14,20))
    d.rounded_rectangle([96,1862,984,1874],radius=6,fill=(255,255,255,35))
    d.rounded_rectangle([96,1862,96+888*min(1,t/DUR),1874],radius=6,fill=accent)
    return im
frame(5.4).save(cfg["cover"],quality=92)
cmd=["ffmpeg","-y","-f","rawvideo","-pix_fmt","rgb24","-s",f"{W}x{H}","-r",str(FPS),"-i","-","-an","-c:v","libx264","-pix_fmt","yuv420p","-profile:v","high","-level","4.1","-movflags","+faststart",cfg["out"]]
proc=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
for n in range(FPS*DUR):
    proc.stdin.write(frame(n/FPS).tobytes())
proc.stdin.close(); err=proc.stderr.read().decode(); rc=proc.wait()
if rc: raise SystemExit(err[-2000:])
print(json.dumps({"video":cfg["out"],"cover":cfg["cover"],"width":W,"height":H,"duration_seconds":DUR,"instrument":cfg["instrument"],"direction":cfg["direction"],"entry":cfg["entry"],"sl":cfg["sl"],"tp":cfg["tp"],"datos":datos,"ejemplo":bool(cfg.get("ejemplo"))}))
`;
const cfg = { instrument, direction, entry, sl, tp, out, cover, ejemplo: !!a.ejemplo, datos };
const r = spawnSync('python3', ['-c', py, JSON.stringify(cfg)], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
if (r.status !== 0) { process.stderr.write(r.stderr || r.stdout); process.exit(r.status || 1); }
process.stdout.write(r.stdout);
