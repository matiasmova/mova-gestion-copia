import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib'
import { moneda, fechaCorta } from './gestionFormat'
import { configActual } from './config'
import { PCT_ANTICIPO, totalAPagarHoy, type EstadoPresupuesto } from './estadoObra'
import { codigoPresupuesto } from './codigoPresupuesto'

// Informe de pagos para el cliente (diseño "resumen de cuenta"):
// franja naranja, la cifra de hoy grande con el botón Pagar, la barra de la
// obra (pagado / hoy / después), los 3 pasos de pago, los pagos con el saldo
// que quedó, el trabajo hecho y un cierre de agradecimiento.

export type DatosInformePagos = {
  id: number // presupuesto (para el código MV-XXXXX)
  cliente: string
  obra: string
  titulo: string
  estado: EstadoPresupuesto
  linkPago?: string | null
}

const NARANJA = rgb(0.894, 0.455, 0.059) // #E4740F
const NARANJA_OSC = rgb(0.761, 0.369, 0.02) // #C25E05
const NARANJA_SUAVE = rgb(1, 0.949, 0.898) // #FFF2E5
const NARANJA_CLARO = rgb(1, 0.702, 0.42) // #FFB36B
const OSCURO = rgb(0.078, 0.094, 0.122) // #14181F
const TEXTO = rgb(0.24, 0.27, 0.32)
const GRIS = rgb(0.416, 0.451, 0.51) // #6A7382
const GRIS_CLARO = rgb(0.945, 0.953, 0.965) // #F1F3F6
const GRIS_BORDE = rgb(0.914, 0.925, 0.941)
const GRIS_BARRA = rgb(0.933, 0.941, 0.953)
const VERDE = rgb(0.122, 0.541, 0.322) // #1F8A52
const VERDE_BTN = rgb(0.122, 0.616, 0.361)
const VERDE_SUAVE = rgb(0.906, 0.961, 0.925) // #E7F5EC
const VERDE_PAGO = rgb(0.957, 0.98, 0.965)
const BLANCO = rgb(1, 1, 1)
const BEIGE_BORDE = rgb(0.945, 0.835, 0.722)
const MARRON = rgb(0.478, 0.263, 0)

function win(s: string): string {
  return (s ?? '').replace(/[  ]/g, ' ').replace(/[‒-―−]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x00-\xFF]/g, '')
}
const fechaLarga = (d = new Date()) => d.toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' })

export async function generarPdfInformePagos(d: DatosInformePagos): Promise<Blob> {
  const e = d.estado
  const emp = configActual().empresa
  const codigo = codigoPresupuesto(d.id)
  const trabajo = d.obra && d.obra !== 'Sin obra asociada' ? d.obra : d.titulo
  const pdf = await PDFDocument.create()
  pdf.setTitle(win(`Informe de pagos ${codigo} · ${trabajo}`), { showInWindowTitleBar: true })
  pdf.setAuthor(win(emp.nombre))
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)

  const W = 595.28, H = 841.89, M = 36, CW = W - 2 * M
  let page: PDFPage = pdf.addPage([W, H])
  let y = H

  // ---------- Utilidades ----------
  const ancho = (t: string, s: number, f: PDFFont = font) => f.widthOfTextAtSize(win(t), s)
  const texto = (t: string, x: number, yy: number, s: number, f: PDFFont = font, c: RGB = TEXTO) => page.drawText(win(t), { x, y: yy, size: s, font: f, color: c })
  const derecha = (t: string, r: number, yy: number, s: number, f: PDFFont = font, c: RGB = TEXTO) => texto(t, r - ancho(t, s, f), yy, s, f, c)
  const espaciado = (t: string, x: number, yy: number, s: number, c: RGB, sep = 1.1) => {
    let xx = x
    for (const ch of win(t)) { page.drawText(ch, { x: xx, y: yy, size: s, font: bold, color: c }); xx += bold.widthOfTextAtSize(ch, s) + sep }
    return xx - sep - x
  }
  const anchoEsp = (t: string, s: number, sep = 1.1) => [...win(t)].reduce((a, ch) => a + bold.widthOfTextAtSize(ch, s) + sep, -sep)
  // Rectángulo redondeado: x, borde de arriba, ancho, alto.
  const caja = (x: number, arriba: number, w: number, h: number, o: { fondo?: RGB; borde?: RGB; r?: number } = {}) => {
    const r = Math.min(o.r ?? 8, w / 2, h / 2)
    page.drawSvgPath(`M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`, {
      x, y: arriba, ...(o.fondo ? { color: o.fondo } : {}), ...(o.borde ? { borderColor: o.borde, borderWidth: 0.8 } : { borderWidth: 0 }),
    })
  }
  const tilde = (cx: number, cy: number, r: number, fondo: RGB, color: RGB = BLANCO) => {
    page.drawCircle({ x: cx, y: cy, size: r, color: fondo })
    page.drawLine({ start: { x: cx - r * 0.42, y: cy }, end: { x: cx - r * 0.1, y: cy - r * 0.34 }, thickness: r * 0.22, color })
    page.drawLine({ start: { x: cx - r * 0.1, y: cy - r * 0.34 }, end: { x: cx + r * 0.46, y: cy + r * 0.38 }, thickness: r * 0.22, color })
  }
  const partir = (t: string, s: number, maxW: number, f: PDFFont = font) => {
    const out: string[] = []; let r = ''
    for (const p of win(t).split(/\s+/).filter(Boolean)) { const q = r ? `${r} ${p}` : p; if (f.widthOfTextAtSize(q, s) > maxW && r) { out.push(r); r = p } else r = q }
    if (r) out.push(r)
    return out
  }
  const PIE = 46
  const lugar = (alto: number) => {
    if (y - alto >= PIE + 10) return
    page = pdf.addPage([W, H]); y = H - M
    texto(`Informe de pagos ${codigo} · ${trabajo}`, M, y, 7.5, font, GRIS); derecha('continuación', M + CW, y, 7.5, font, GRIS)
    y -= 22
  }
  const titulo = (t: string) => {
    lugar(40)
    page.drawRectangle({ x: M, y: y - 3, width: 3.2, height: 14, color: NARANJA })
    texto(t, M + 10, y, 12, bold, OSCURO)
    y -= 20
  }

  // ---------- Franja naranja ----------
  const altoBanda = 84
  page.drawRectangle({ x: 0, y: H - altoBanda, width: W, height: altoBanda, color: NARANJA })
  texto(emp.nombre.split(' ')[0].toUpperCase() || 'MOVA', M, H - 40, 22, bold, BLANCO)
  espaciado(emp.nombre.split(' ').slice(1).join(' ').toUpperCase() || 'TECNOLOGIA SMART', M, H - 54, 6.5, BLANCO, 1.6)
  espaciado('INFORME DE PAGOS', M + CW - anchoEsp('INFORME DE PAGOS', 7.5, 1.4), H - 30, 7.5, BLANCO, 1.4)
  derecha(codigo, M + CW, H - 48, 15, bold, BLANCO)
  derecha(fechaLarga(), M + CW, H - 60, 8.5, font, BLANCO)
  y = H - altoBanda

  // ---------- Etiquetas: cliente, obra, estado ----------
  {
    const chips: [string, string][] = [['Cliente ', d.cliente], ['Obra ', trabajo], ['', e.terminada ? 'Obra terminada' : `En obra · ${Math.round(e.avance)}%`]]
    let x = M
    const h = 20, top = y + 10
    for (const [et, val] of chips) {
      const extraTilde = et === '' && e.terminada ? 12 : 0
      const w = Math.min(CW - (x - M), ancho(et, 8.5) + ancho(val, 8.5, bold) + 20 + extraTilde)
      if (w < 60) break
      caja(x, top, w, h, { fondo: BLANCO, borde: BEIGE_BORDE, r: 10 })
      let tx = x + 10
      if (extraTilde) { tilde(tx + 4, top - h / 2, 4, VERDE); tx += extraTilde }
      if (et) { texto(et, tx, top - 13.5, 8.5, font, GRIS); tx += ancho(et, 8.5) }
      texto(val, tx, top - 13.5, 8.5, bold, OSCURO)
      x += w + 6
    }
    y = top - h - 16
  }

  // ---------- La cifra de hoy ----------
  const hoy = totalAPagarHoy(e)
  {
    const h = 88, top = y
    caja(M, top, CW, h, { fondo: OSCURO, r: 14 })
    const alDia = hoy <= 0.5
    espaciado(alDia ? 'ESTÁS AL DÍA' : 'HOY TENÉS PARA PAGAR', M + 18, top - 22, 7.5, NARANJA_CLARO, 1.5)
    texto(moneda(alDia ? 0 : hoy), M + 18, top - 54, 30, bold, BLANCO)
    texto(alDia ? 'No hay nada pendiente por ahora. ¡Gracias!' : e.gastoExtraPendiente > 0.5 ? 'Por el trabajo hecho y los gastos a reintegrar, descontando lo que ya pagaste.' : 'Por el trabajo ya hecho, descontando lo que ya pagaste.', M + 18, top - 72, 8.5, font, rgb(0.79, 0.81, 0.84))
    if (!alDia) {
      const bw = 122, bh = 36, bx = M + CW - 18 - bw, by = top - (h - bh) / 2
      caja(bx, by, bw, bh, { fondo: VERDE_BTN, r: 10 })
      page.drawCircle({ x: bx + 20, y: by - bh / 2, size: 9, color: BLANCO })
      texto('$', bx + 20 - ancho('$', 11, bold) / 2, by - bh / 2 - 4, 11, bold, VERDE_BTN)
      texto('Pagar ahora', bx + 36, by - bh / 2 - 4, 11, bold, BLANCO)
      if (d.linkPago) {
        page.node.addAnnot(pdf.context.register(pdf.context.obj({
          Type: 'Annot', Subtype: 'Link', Rect: [bx, by - bh, bx + bw, by], Border: [0, 0, 0],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of(d.linkPago) },
        })))
      }
    }
    y = top - h - 26
  }

  // ---------- Cómo va tu cuenta ----------
  const total = e.totalActualizado + Math.max(0, e.gastoExtraPendiente)
  const pagado = Math.min(e.cobrado, total)
  const despues = Math.max(0, total - pagado - hoy)
  titulo('Cómo va tu cuenta')
  {
    const h = 22, top = y + 4
    caja(M, top, CW, h, { fondo: GRIS_BARRA, r: 11 })
    // Barra: naranja hasta lo de hoy y, encima, verde hasta lo pagado (los extremos quedan redondeados).
    const wPag = total > 0 ? (pagado / total) * CW : 0
    const wHoy = total > 0 ? (Math.min(hoy, total - pagado) / total) * CW : 0
    if (wPag + wHoy > 1) caja(M, top, Math.max(h, wPag + wHoy), h, { fondo: NARANJA, r: 11 })
    if (wPag > 1) {
      caja(M, top, Math.max(h, wPag), h, { fondo: VERDE, r: 11 })
      if (wHoy > 1) page.drawRectangle({ x: M + Math.max(h, wPag) - 11, y: top - h, width: 11, height: h, color: VERDE })
    }
    const et = (t: string, x0: number, w: number) => { if (ancho(t, 8.5, bold) + 20 < w) texto(t, x0 + 10, top - 14.5, 8.5, bold, BLANCO) }
    if (wPag > 1) et(`Pagado · ${Math.round((pagado / total) * 100)}%`, M, wPag)
    if (wHoy > 1) et(`Hoy · ${Math.round((wHoy / CW) * 100)}%`, M + wPag, wHoy)
    y = top - h - 10
    const tarjetas: [string, number, RGB, RGB][] = [['Ya pagaste', pagado, VERDE_SUAVE, VERDE], [hoy > 0.5 ? 'Hoy' : 'Al terminar', hoy > 0.5 ? hoy : despues, NARANJA_SUAVE, NARANJA_OSC], ['Total de la obra', total, GRIS_CLARO, OSCURO]]
    const tw = (CW - 16) / 3, th = 46
    tarjetas.forEach(([t, v, f, c], i) => {
      const x0 = M + i * (tw + 8)
      caja(x0, y, tw, th, { fondo: f, r: 10 })
      texto(t, x0 + 12, y - 16, 8.5, bold, c)
      texto(moneda(v), x0 + 12, y - 35, 14, bold, c)
    })
    y -= th + 26
  }

  // ---------- Cómo se paga la obra ----------
  titulo('Cómo se paga la obra')
  {
    const sena = e.anticipo
    const porAvance = Math.max(0, e.trabajoHecho - sena)
    const alFinal = Math.max(0, e.totalActualizado - Math.max(sena, e.trabajoHecho))
    type Est = 'ok' | 'hoy' | 'fut' | 'nada'
    const estSena: Est = pagado + 0.5 >= sena ? 'ok' : 'hoy'
    const estAvance: Est = porAvance <= 0.5 ? (e.terminada ? 'nada' : 'fut') : pagado + 0.5 >= sena + porAvance ? 'ok' : estSena === 'hoy' ? 'fut' : 'hoy'
    const estFinal: Est = alFinal <= 0.5 ? 'nada' : 'fut'
    const pasos: { t: string; s: string; v: number; est: Est; ico: 'sena' | 'avance' | 'fin' }[] = [
      { t: `Seña del ${PCT_ANTICIPO}%`, s: 'Al confirmar el trabajo', v: sena, est: estSena, ico: 'sena' },
      { t: 'Según el avance', s: `Lo que se va haciendo, por encima de la seña · obra al ${Math.round(e.avance)}%`, v: porAvance, est: estAvance, ico: 'avance' },
      { t: 'Al terminar', s: 'El resto, con la obra entregada', v: alFinal, est: estFinal, ico: 'fin' },
    ]
    const tw = (CW - 16) / 3
    const altos = pasos.map((p) => partir(p.s, 8, tw - 24).length)
    const th = 110 + Math.max(...altos) * 10
    lugar(th + 10)
    pasos.forEach((p, i) => {
      const x0 = M + i * (tw + 8), top = y
      caja(x0, top, tw, th, { fondo: BLANCO, borde: GRIS_BORDE, r: 12 })
      const cx = x0 + 24, cy = top - 24
      if (p.ico === 'sena') tilde(cx, cy, 12, VERDE_SUAVE, VERDE)
      else if (p.ico === 'avance') {
        page.drawCircle({ x: cx, y: cy, size: 12, color: NARANJA_SUAVE })
        ;[[-5.5, 5], [-1.5, 9], [2.5, 13]].forEach(([dx, hh]) => page.drawRectangle({ x: cx + dx, y: cy - 6.5, width: 3.2, height: hh, color: NARANJA }))
      } else {
        page.drawCircle({ x: cx, y: cy, size: 12, color: GRIS_CLARO })
        page.drawLine({ start: { x: cx - 4, y: cy - 7 }, end: { x: cx - 4, y: cy + 7 }, thickness: 1.6, color: GRIS })
        page.drawSvgPath('M 0 0 L 10 0 L 7.5 3.5 L 10 7 L 0 7 Z', { x: cx - 4, y: cy + 7, color: rgb(0.72, 0.75, 0.79) })
      }
      let yy = top - 52
      texto(p.t, x0 + 12, yy, 10.5, bold, OSCURO); yy -= 13
      for (const r of partir(p.s, 8, tw - 24)) { texto(r, x0 + 12, yy, 8, font, GRIS); yy -= 10 }
      yy -= 6
      texto(moneda(p.v), x0 + 12, yy, 12, bold, OSCURO); yy -= 10
      const [fondo, color, et] = p.est === 'ok' ? [VERDE_SUAVE, VERDE, 'Pagado'] : p.est === 'hoy' ? [NARANJA_SUAVE, NARANJA_OSC, `Hoy ${moneda(hoy)}`] : p.est === 'fut' ? [GRIS_CLARO, GRIS, 'Más adelante'] : [GRIS_CLARO, GRIS, 'No queda nada']
      const ew = ancho(et, 7.5, bold) + (p.est === 'ok' ? 22 : 14)
      caja(x0 + 12, yy, ew, 14, { fondo, r: 7 })
      let ex = x0 + 19
      if (p.est === 'ok') { tilde(ex + 2.5, yy - 7, 3.2, fondo, color); ex += 8 }
      texto(et, ex, yy - 10, 7.5, bold, color)
    })
    y -= th + 26
  }

  // ---------- Tus pagos ----------
  titulo('Tus pagos')
  if (!e.pagos.length) { texto('Todavía no registramos pagos.', M, y - 2, 10, font, GRIS); y -= 24 }
  else {
    let resta = total
    const orden = [...e.pagos].sort((a, b) => (a.fecha ?? '').localeCompare(b.fecha ?? ''))
    for (const p of orden) {
      resta = Math.max(0, resta - p.monto)
      const h = 40
      lugar(h + 6)
      caja(M, y, CW, h, { fondo: VERDE_PAGO, r: 10 })
      tilde(M + 22, y - h / 2, 10, VERDE)
      const medio = p.medio ? ` · ${p.medio.replace('_', ' ').replace(/^./, (c) => c.toUpperCase())}` : ''
      texto(`Pago recibido${medio}`, M + 42, y - 17, 10, bold, OSCURO)
      texto(fechaCorta(p.fecha), M + 42, y - 30, 8.5, font, GRIS)
      derecha(moneda(p.monto), M + CW - 14, y - 17, 11, bold, VERDE)
      derecha(`quedó ${moneda(resta)}`, M + CW - 14, y - 30, 8, bold, GRIS)
      y -= h + 6
    }
    derecha(`Total pagado  ${moneda(pagado)}`, M + CW, y - 6, 10, bold, VERDE)
    y -= 34
  }

  // ---------- Trabajo hecho ----------
  {
    const det = (e.detalleAvance ?? []).filter((x) => x.descripcion?.trim())
    titulo(`Trabajo hecho · ${Math.round(e.avance)}%`)
    if (det.length) {
      let x = M
      const hh = 17
      lugar(hh + 6)
      for (const it of det) {
        const listo = it.avance >= 99.5
        const nombre = win(it.descripcion.split('\n')[0]).slice(0, 70)
        const et = listo ? nombre : `${nombre} · ${Math.round(it.avance)}%`
        const w = Math.min(CW, ancho(et, 8) + (listo ? 26 : 16))
        if (x + w > M + CW) { x = M; y -= hh + 5; lugar(hh + 6) }
        caja(x, y, w, hh, { fondo: GRIS_CLARO, r: 8.5 })
        let tx = x + 8
        if (listo) { tilde(tx + 3.5, y - hh / 2, 3.6, GRIS_CLARO, VERDE); tx += 10 }
        texto(et, tx, y - 11.5, 8, font, OSCURO)
        x += w + 5
      }
      y -= hh + 22
    } else { texto(e.terminada ? 'Obra terminada.' : `La obra va al ${Math.round(e.avance)}%.`, M, y - 2, 10, font, GRIS); y -= 24 }
  }

  // ---------- Gracias ----------
  {
    const h = 50
    lugar(h + 4)
    caja(M, y, CW, h, { fondo: NARANJA_SUAVE, r: 12 })
    texto(`¡Gracias por confiar en ${emp.nombre.split(' ')[0] || 'MOVA'}!`, M + 16, y - 21, 12, bold, OSCURO)
    const contacto = [emp.telefono ? `Ante cualquier duda escribinos al ${emp.telefono}` : '', emp.instagram ? `IG ${emp.instagram}` : ''].filter(Boolean).join(' · ')
    texto(contacto, M + 16, y - 36, 8.5, font, MARRON)
    if (emp.web) derecha(emp.web.replace(/^https?:\/\//, '').replace(/^www\./, ''), M + CW - 16, y - 29, 8.5, font, MARRON)
    y -= h
  }

  // ---------- Pie ----------
  const paginas = pdf.getPages()
  paginas.forEach((p, i) => {
    const t = win(`${emp.nombre} · Informe emitido el ${fechaCorta(new Date().toISOString().slice(0, 10))}`)
    p.drawText(t, { x: M, y: 24, size: 7, font, color: GRIS })
    const pg = win(`Página ${i + 1} de ${paginas.length}`)
    p.drawText(pg, { x: W - M - font.widthOfTextAtSize(pg, 7), y: 24, size: 7, font, color: GRIS })
  })
  const bytes = await pdf.save()
  return new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' })
}
