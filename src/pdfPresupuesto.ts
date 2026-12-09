import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type RGB, type PDFPage } from 'pdf-lib'
import { normalizarBeneficios } from './DescripcionBeneficios'
import logoUrl from './assets/mova-logo.png'
import { moneda, fechaCorta } from './gestionFormat'
import type { ItemPresupuesto } from './NuevoPresupuesto'
import { importeBruto, importeNeto, partirDescripcion, pctItem, formatoPct } from './presupuestoCalculos'
import { ahorroModificaciones, antesYAhora, descuentoAgregado, etiquetaModificacion } from './presupuestoModificaciones'
import { cargarSolucionesPresupuesto, type SolucionPresupuesto } from './presupuestoSoluciones'
import { configActual, lineaContacto, textoCondicion } from './config'
import { cargarEstadoPresupuesto, mensajeEstado, PCT_ANTICIPO, totalAPagarHoy, type EstadoPresupuesto } from './estadoObra'
import { cargarDatosContacto, type DatosContacto } from './presupuestoContacto'
import { codigoPresupuesto, nombreArchivo } from './codigoPresupuesto'
import { supabase } from './supabase'
import { cargarFormasPago, textoMedios, type FormasPago } from './formasPago'
import { cargarResumenDoc, incluyeDe, partesConItems, totalItems, type ResumenDoc } from './resumenDocumento'

export const GRUPOS_DOCUMENTO: Record<string, string> = {
  producto: 'Productos y equipos', servicio: 'Servicios', material: 'Materiales',
  mano_obra: 'Mano de obra e instalación', otro: 'Otros',
}

// Agrupa los ítems por tipo, en el orden en que aparecen. Lo usan el PDF y la
// vista en pantalla (DocumentoPresupuesto.tsx) para que se vean iguales.
export function agruparPorTipo(items: ItemPresupuesto[]) {
  const grupos: { clave: string; titulo: string; items: ItemPresupuesto[] }[] = []
  for (const it of items) {
    const c = it.tipo || 'otro'
    let g = grupos.find((x) => x.clave === c)
    if (!g) { g = { clave: c, titulo: GRUPOS_DOCUMENTO[c] ?? c, items: [] }; grupos.push(g) }
    g.items.push(it)
  }
  return grupos
}

export type DatosPdf = {
  id: number; titulo: string; descripcion?: string | null; fecha: string; validez_dias?: number | null
  subtotal: number; descuento: number; total: number; notas?: string | null
  items: ItemPresupuesto[]; cliente: string; obra: string
  // Opcionales: si no se pasan, se leen de la base.
  soluciones?: SolucionPresupuesto[]
  estado?: EstadoPresupuesto | null
  contacto?: DatosContacto | null
  // "Formas de uso y recomendaciones": solo si se eligió incluirlas (null = no van).
  recomendaciones?: string | null
  // "Lo que ganás con este trabajo": beneficios de la obra (fase 46).
  beneficios?: { titulo: string; descripcion: string }[]
  // Formas de pago que acepta (solo informativas).
  formasPago?: FormasPago
  // Cómo lo ve el cliente: detallado o resumido por secciones (null = detallado).
  resumenDoc?: ResumenDoc | null
  // Campo viejo, ya no se usa (se deja para no romper llamadas anteriores).
  resumen?: unknown
}

// Carga todo lo que el documento necesita (estado de obra, soluciones y contacto).
export async function completarDatosDocumento(d: DatosPdf): Promise<DatosPdf> {
  // Ojo: la fila de "presupuestos" trae una columna "estado" ('aceptado', 'borrador'…) que NO es
  // el estado de obra. Solo se reutiliza si es un estado de obra ya calculado.
  const estadoValido = (x: unknown): x is EstadoPresupuesto | null =>
    x === null || (typeof x === 'object' && x !== null && Array.isArray((x as EstadoPresupuesto).linea))
  const [estado, soluciones, contacto, recomendaciones, formasPago, resumenDoc] = await Promise.all([
    estadoValido(d.estado) ? Promise.resolve(d.estado) : cargarEstadoPresupuesto(d.id, Number(d.total) || 0),
    d.soluciones ? Promise.resolve(d.soluciones) : cargarSolucionesPresupuesto(d.id).catch(() => [] as SolucionPresupuesto[]),
    d.contacto !== undefined ? Promise.resolve(d.contacto) : cargarDatosContacto(d.id).catch(() => null),
    d.recomendaciones !== undefined ? Promise.resolve(d.recomendaciones) : cargarRecomendaciones(d.id),
    d.formasPago !== undefined ? Promise.resolve(d.formasPago) : cargarFormasPago(d.id),
    d.resumenDoc !== undefined ? Promise.resolve(d.resumenDoc) : cargarResumenDoc(d.id),
  ])
  // Descripción y beneficios: los de la obra si el presupuesto ya tiene obra; si no, los del presupuesto.
  let descripcion = d.descripcion ?? null
  let beneficios = d.beneficios
  if (beneficios === undefined) {
    beneficios = []
    try {
      const rp = await supabase.from('presupuestos').select('obra_id, beneficios').eq('id', d.id).maybeSingle()
      const fila = (rp.error ? null : rp.data) as { obra_id?: number | null; beneficios?: unknown } | null
      beneficios = normalizarBeneficios(fila?.beneficios)
      const obraId = fila?.obra_id ?? (await supabase.from('presupuestos').select('obra_id').eq('id', d.id).maybeSingle()).data?.obra_id
      if (obraId != null) {
        const ro = await supabase.from('obras').select('descripcion, beneficios').eq('id', obraId).maybeSingle()
        const ob = (ro.error ? (await supabase.from('obras').select('descripcion').eq('id', obraId).maybeSingle()).data : ro.data) as { descripcion?: string | null; beneficios?: unknown } | null
        if (ob?.descripcion?.trim()) descripcion = ob.descripcion.trim()
        const bo = normalizarBeneficios(ob?.beneficios)
        if (bo.length) beneficios = bo
      }
    } catch (e) { console.error(e) }
  }
  return { ...d, descripcion, beneficios, estado, soluciones, contacto, recomendaciones, formasPago, resumenDoc }
}

// Recomendaciones guardadas del presupuesto, si se eligió incluirlas.
export async function cargarRecomendaciones(id: number): Promise<string | null> {
  try {
    const { data, error } = await supabase.from('presupuestos').select('recomendaciones, recomendaciones_incluir').eq('id', id).maybeSingle()
    if (error || !data) return null
    const texto = String(data.recomendaciones ?? '').trim()
    return data.recomendaciones_incluir && texto ? texto : null
  } catch { return null }
}

// Texto guardado → una recomendación por renglón (sin viñetas escritas a mano).
export function lineasRecomendaciones(texto: string | null | undefined): string[] {
  return (texto ?? '').split('\n').map((l) => l.replace(/^[\s•\-*·]+/, '').trim()).filter(Boolean)
}

// Nombre del archivo: Cliente_Obra_fecha_código.pdf
export const nombreArchivoPresupuesto = (d: Pick<DatosPdf, 'id' | 'cliente' | 'obra'> & { titulo?: string; descripcion?: string | null }) => nombreArchivo(d.cliente, d.obra, d.id, 'Presupuesto', d.descripcion, d.titulo)

// Color de marca en hex, usado también en la vista en pantalla.
export const COLOR_MARCA_HEX = '#DE7015'

// Paleta
const NARANJA = rgb(0.871, 0.439, 0.082) // #DE7015
const NARANJA_SUAVE = rgb(1, 0.933, 0.867) // #FFEEDD
const NARANJA_OSC = rgb(0.659, 0.314, 0.031) // #A85008
const AVISO_FONDO = rgb(1, 0.965, 0.925)
const AVISO_BORDE = rgb(0.965, 0.839, 0.702)
const OSCURO = rgb(0.078, 0.094, 0.118) // #14181E
const TEXTO = rgb(0.357, 0.384, 0.439)
const GRIS = rgb(0.541, 0.576, 0.627)
const GRIS_CLARO = rgb(0.965, 0.969, 0.976)
const LINEA = rgb(0.91, 0.918, 0.933)
const LINEA_SUAVE = rgb(0.945, 0.949, 0.957)
const VERDE = rgb(0.137, 0.463, 0.306)
const VERDE_SUAVE = rgb(0.925, 0.965, 0.945)
const VERDE_CLARO = rgb(0.498, 0.82, 0.639)
const GRIS_CAJA = rgb(0.788, 0.808, 0.839)
const DIVISOR_CAJA = rgb(0.224, 0.251, 0.294)
const BLANCO = rgb(1, 1, 1)

// Tamaños de letra
const F_GRANDE = 16.5
const F_CIFRA = 14
const F_NORMAL = 9
const F_CHICO = 7.5
const F_MINI = 6.8
// Textos (descripciones, notas, condiciones): más grandes para leer cómodo.
const F_TIT = 11.5
const F_TXT = 10.5
// Condiciones generales: letra chica (es texto legal, va al final).
const F_COND = 7.6

// Sanitiza a caracteres que las fuentes estándar (WinAnsi) pueden dibujar.
function win(s: string): string {
  return (s ?? '')
    .replace(/[  ]/g, ' ')
    .replace(/[‒-―−]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/→/g, '->')
    .replace(/[^\x00-\xFF]/g, '')
}

const conSigno = (n: number) => (n < 0 ? `- ${moneda(Math.abs(n))}` : `+ ${moneda(n)}`)

// Foto de un comprobante → JPEG liviano y derecho (el navegador aplica la
// rotación de la cámara al dibujarla). Sirve también para HEIC en el iPhone.
export async function imagenAJpeg(blob: Blob): Promise<{ bytes: ArrayBuffer; w: number; h: number }> {
  const url = URL.createObjectURL(blob)
  try {
    const img = document.createElement('img')
    await new Promise<void>((ok, mal) => { img.onload = () => ok(); img.onerror = () => mal(new Error('imagen')); img.src = url })
    const max = 1600
    let w = img.naturalWidth, h = img.naturalHeight
    if (w > max || h > max) { const r = Math.min(max / w, max / h); w = Math.round(w * r); h = Math.round(h * r) }
    const canvas = document.createElement('canvas')
    canvas.width = w; canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const jpg = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.82))
    if (!jpg) throw new Error('jpeg')
    return { bytes: await jpg.arrayBuffer(), w, h }
  } finally { URL.revokeObjectURL(url) }
}

// Cómo van los comprobantes de los gastos a reintegrar:
//  · 'boton': un botón "Descargar factura" con link permanente (función "comprobante").
//  · 'anexo': las fotos/PDF agregados al final del documento.
//  · 'no':    sin comprobantes.
export type ModoComprobantes = 'boton' | 'anexo' | 'no'
const MODO_KEY = 'mova_modo_comprobantes'
export function leerModoComprobantes(): ModoComprobantes {
  try { const v = localStorage.getItem(MODO_KEY); return v === 'anexo' || v === 'no' ? v : 'boton' } catch { return 'boton' }
}
export function guardarModoComprobantes(m: ModoComprobantes) { try { localStorage.setItem(MODO_KEY, m) } catch { /* sin almacenamiento */ } }

// Links permanentes de descarga (si la función "comprobante" no está instalada, null).
async function linksComprobantes(ids: number[]): Promise<Record<number, string> | null> {
  if (!ids.length) return {}
  try {
    const { data, error } = await supabase.functions.invoke('comprobante', { body: { ids } })
    if (error || !data?.links) return null
    return data.links as Record<number, string>
  } catch { return null }
}

// soloPagos: informe de pagos (mismo formato, sin el detalle del presupuesto ni las condiciones).
export async function generarPdfPresupuesto(entrada: DatosPdf, opciones: { comprobantes?: ModoComprobantes; onAviso?: (msg: string) => void; linkPago?: string | null; soloPagos?: boolean } = {}): Promise<Blob> {
  const d = await completarDatosDocumento(entrada)
  const estado = d.estado ?? null
  const soloPagos = !!opciones.soloPagos && !!estado
  const soluciones = d.soluciones ?? []
  const contacto = d.contacto ?? null

  const pdf = await PDFDocument.create()
  // Título del documento (lo muestran los visores de PDF): "Presupuesto MV-XXXXX · Cliente · Trabajo".
  {
    const trabajo = d.obra && d.obra !== 'Sin obra asociada' ? d.obra : d.titulo
    const que = d.descripcion?.trim() ? ` · ${d.descripcion.trim().replace(/\s+/g, ' ').slice(0, 80)}` : ''
    pdf.setTitle(`${opciones.soloPagos ? 'Informe de pagos' : 'Presupuesto'} ${codigoPresupuesto(d.id)} · ${trabajo}${que}`, { showInWindowTitleBar: true })
    pdf.setAuthor(configActual().empresa.nombre)
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  let logo: Awaited<ReturnType<typeof pdf.embedPng>> | null = null
  try { logo = await pdf.embedPng(await fetch(logoUrl).then((r) => r.arrayBuffer())) } catch { logo = null }

  const W = 595.28, H = 841.89, M = 40
  const CW = W - 2 * M
  const PIE = M + 34
  const codigo = codigoPresupuesto(d.id)
  const validez = d.validez_dias ?? configActual().presupuestos.validezDias
  const venceEl = fechaCorta(new Date(new Date(`${d.fecha.slice(0, 10)}T12:00:00`).getTime() + validez * 86400000).toISOString().slice(0, 10))
  // Comprobantes de los gastos: botón con link permanente o anexo al final.
  let modo: ModoComprobantes = opciones.comprobantes ?? 'boton'
  const gastosCon = !estado || modo === 'no' ? [] : estado.gastosExtra.filter((g) => g.comprobante)
  let links: Record<number, string> = {}
  if (modo === 'boton' && gastosCon.length) {
    const r = await linksComprobantes(gastosCon.map((g) => g.id))
    if (r) links = r
    else { modo = 'anexo'; opciones.onAviso?.('Falta instalar la función "comprobante" en Supabase: por ahora los comprobantes van adjuntos al final.') }
  }
  const conComprobante = modo === 'anexo' ? gastosCon : []
  let page: PDFPage = pdf.addPage([W, H])
  let y = H - M

  // ---------- Utilidades ----------
  const texto = (t: string, x: number, yy: number, size: number, f: PDFFont = font, color: RGB = TEXTO) =>
    page.drawText(win(t), { x, y: yy, size, font: f, color })
  const ancho = (t: string, size: number, f: PDFFont = font) => f.widthOfTextAtSize(win(t), size)
  const derecha = (t: string, right: number, yy: number, size: number, f: PDFFont = font, color: RGB = TEXTO) =>
    texto(t, right - ancho(t, size, f), yy, size, f, color)
  // Mayúsculas con letras separadas (títulos y etiquetas).
  const SEP = 1.1
  const anchoEsp = (t: string, size: number, f: PDFFont = bold) => {
    const s = win(t); return s.length ? f.widthOfTextAtSize(s, size) + SEP * (s.length - 1) : 0
  }
  const espaciado = (t: string, x: number, yy: number, size: number, color: RGB = GRIS, f: PDFFont = bold) => {
    let xx = x
    for (const c of win(t)) { page.drawText(c, { x: xx, y: yy, size, font: f, color }); xx += f.widthOfTextAtSize(c, size) + SEP }
    return xx - SEP - x
  }
  const espaciadoDer = (t: string, right: number, yy: number, size: number, color: RGB = GRIS) => espaciado(t, right - anchoEsp(t, size), yy, size, color)
  const rect = (x: number, yy: number, w: number, h: number, color: RGB) => page.drawRectangle({ x, y: yy, width: w, height: h, color })
  // Rectángulo con puntas redondeadas; (x, arriba) es la esquina superior izquierda.
  const caja = (x: number, arriba: number, w: number, h: number, o: { fondo?: RGB; borde?: RGB; r?: number } = {}) => {
    const r = Math.min(o.r ?? 7, w / 2, h / 2)
    page.drawSvgPath(`M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`, {
      x, y: arriba, ...(o.fondo ? { color: o.fondo } : {}), ...(o.borde ? { borderColor: o.borde, borderWidth: 0.75 } : { borderWidth: 0 }),
    })
  }
  const linea = (x1: number, yy: number, x2: number, grosor = 0.6, color: RGB = LINEA) =>
    page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness: grosor, color })
  const partir = (t: string, size: number, maxW: number, f: PDFFont = font): string[] => {
    const salida: string[] = []
    for (const crudo of win(t).split('\n')) {
      let renglon = ''
      for (const palabra of crudo.split(/\s+/).filter(Boolean)) {
        const prueba = renglon ? `${renglon} ${palabra}` : palabra
        if (f.widthOfTextAtSize(prueba, size) > maxW && renglon) { salida.push(renglon); renglon = palabra }
        else renglon = prueba
      }
      salida.push(renglon)
    }
    return salida.filter((r, i, arr) => r !== '' || (i > 0 && i < arr.length - 1))
  }
  // Título de sección: mayúsculas espaciadas y una línea fina hasta el borde.
  const titulo = (t: string) => {
    const w = espaciado(t.toUpperCase(), M, y, F_CHICO + 0.4, OSCURO)
    linea(M + w + 8, y + 2.6, M + CW, 0.7)
    y -= 17
  }
  const nuevaPagina = () => {
    page = pdf.addPage([W, H]); y = H - M
    texto(`${soloPagos ? "Informe de pagos" : "Presupuesto"} ${codigo} · ${d.cliente}`, M, y, F_CHICO, font, GRIS)
    derecha('continuación', M + CW, y, F_CHICO, font, GRIS)
    y -= 26
  }
  const lugar = (alto: number) => { if (y - alto < PIE) { nuevaPagina(); return true } return false }
  // Circulito de estado: tilde verde, "!" naranja o vacío (lo que viene).
  const icono = (x: number, yy: number, tipo: 'ok' | 'pendiente' | 'futuro', r = 7) => {
    if (tipo === 'futuro') { page.drawCircle({ x, y: yy, size: r - 0.6, color: BLANCO, borderColor: GRIS_CAJA, borderWidth: 1.1 }); return }
    page.drawCircle({ x, y: yy, size: r, color: tipo === 'ok' ? VERDE : NARANJA })
    if (tipo === 'ok') {
      page.drawLine({ start: { x: x - 3, y: yy }, end: { x: x - 0.8, y: yy - 2.4 }, thickness: 1.3, color: BLANCO })
      page.drawLine({ start: { x: x - 0.8, y: yy - 2.4 }, end: { x: x + 3.2, y: yy + 2.6 }, thickness: 1.3, color: BLANCO })
    } else {
      page.drawLine({ start: { x, y: yy + 3.2 }, end: { x, y: yy - 0.4 }, thickness: 1.4, color: BLANCO })
      page.drawCircle({ x, y: yy - 2.6, size: 0.8, color: BLANCO })
    }
  }
  // Tres tarjetas de cifras; la marcada va llena de naranja (o verde si está al día).
  type Cifra = { e: string; v: string; s?: string; destacada?: 'naranja' | 'verde'; color?: RGB }
  const tarjetas = (cifras: Cifra[]) => {
    const gap = 8, w = (CW - gap * 2) / 3, h = 54
    lugar(h + 8)
    cifras.forEach((c, i) => {
      const x = M + i * (w + gap)
      const fondo = c.destacada === 'naranja' ? NARANJA : c.destacada === 'verde' ? VERDE : undefined
      caja(x, y, w, h, fondo ? { fondo, r: 9 } : { borde: LINEA, r: 9 })
      espaciado(c.e, x + 11, y - 15, F_MINI, fondo ? BLANCO : GRIS)
      let size = F_CIFRA
      while (size > 9 && ancho(c.v, size, bold) > w - 22) size -= 0.5
      texto(c.v, x + 11, y - 33, size, bold, fondo ? BLANCO : (c.color ?? OSCURO))
      if (c.s) texto(partir(c.s, F_CHICO + 0.5, w - 22)[0] ?? '', x + 11, y - 45, F_CHICO + 0.5, font, fondo ? BLANCO : GRIS)
    })
    y -= h + 10
  }
  // Barra de progreso redondeada.
  const barra = (x: number, yy: number, w: number, pct: number, color: RGB = NARANJA, alto = 4.5) => {
    caja(x, yy + alto, w, alto, { fondo: LINEA, r: alto / 2 })
    const p = Math.max(0, Math.min(1, pct))
    if (p > 0) caja(x, yy + alto, Math.max(w * p, alto), alto, { fondo: color, r: alto / 2 })
  }
  // Caja negra de totales: renglones chicos arriba y el total grande abajo.
  const cajaNegra = (renglones: { t: string; v: string; verde?: boolean }[], etiqueta: string, monto: string) => {
    const w = 270, x = M + CW - w
    const h = 22 + renglones.length * 14 + (renglones.length ? 10 : 0) + 18
    lugar(h + 6)
    const arriba = y
    caja(x, y, w, h, { fondo: OSCURO, r: 9 })
    let yy = y - 18
    for (const r of renglones) {
      texto(r.t, x + 14, yy, F_NORMAL - 0.5, font, r.verde ? VERDE_CLARO : GRIS_CAJA)
      derecha(r.v, x + w - 14, yy, F_NORMAL - 0.5, font, r.verde ? VERDE_CLARO : GRIS_CAJA)
      yy -= 14
    }
    if (renglones.length) { linea(x + 14, yy + 6, x + w - 14, 0.7, DIVISOR_CAJA); yy -= 10 }
    espaciado(etiqueta, x + 14, yy + 1, F_CHICO, BLANCO)
    derecha(monto, x + w - 14, yy - 1, F_CIFRA, bold, BLANCO)
    y -= h + 14
    return { arriba, alto: h }
  }
  // Botón con link (anotación del PDF que abre la dirección al tocarla).
  const boton = (etiqueta: string, url: string, x: number, yy: number) => {
    const s2 = win(etiqueta)
    const w = bold.widthOfTextAtSize(s2, F_MINI + 0.4) + 22, h = 13
    caja(x, yy + h - 3.5, w, h, { fondo: NARANJA, r: 3.5 })
    // flechita de descarga
    const fx = x + 8, fy = yy + 3
    page.drawLine({ start: { x: fx, y: fy + 4 }, end: { x: fx, y: fy - 0.5 }, thickness: 1, color: BLANCO })
    page.drawSvgPath('M -2.3 0 L 2.3 0 L 0 2.6 Z', { x: fx, y: fy - 0.2, color: BLANCO })
    page.drawLine({ start: { x: fx - 2.8, y: fy - 3 }, end: { x: fx + 2.8, y: fy - 3 }, thickness: 0.8, color: BLANCO })
    page.drawText(s2, { x: x + 15, y: yy, size: F_MINI + 0.4, font: bold, color: BLANCO })
    const anotacion = pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [x, yy - 3.5, x + w, yy - 3.5 + h], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
    }))
    page.node.addAnnot(anotacion)
  }

  // ---------- Encabezado ----------
  if (logo) {
    const lh = 34, lw = lh * (logo.width / logo.height)
    page.drawImage(logo, { x: M, y: y - lh + 4, width: lw, height: lh })
  }
  espaciadoDer(soloPagos ? 'INFORME DE PAGOS' : estado ? 'PRESUPUESTO Y ESTADO DE OBRA' : 'PRESUPUESTO', M + CW, y - 2, F_MINI, NARANJA); y -= 20
  derecha(codigo, M + CW, y, 17, bold, OSCURO); y -= 12
  derecha(estado ? `Emitido ${fechaCorta(d.fecha)} · Actualizado ${fechaCorta(estado.ultimaActualizacion)}` : `Emitido ${fechaCorta(d.fecha)} · Válido hasta ${venceEl}`, M + CW, y, F_CHICO, font, GRIS)
  y -= 14
  caja(M, y, CW, 2.2, { fondo: LINEA, r: 1.1 })
  caja(M, y, CW * 0.18, 2.2, { fondo: NARANJA, r: 1.1 })
  y -= 14

  // ---------- Cliente / obra / condiciones ----------
  const hayObra = !!d.obra && d.obra !== 'Sin obra asociada'
  const gap = 8
  const anchos = [(CW - 2 * gap) * 0.38, (CW - 2 * gap) * 0.36, (CW - 2 * gap) * 0.26]
  const etapa = !estado ? null : estado.terminada ? 'Obra finalizada' : estado.enObra ? `En obra · avance ${estado.avance}%` : 'Presupuesto aceptado'
  const partes = [
    { e: 'CLIENTE', n: d.cliente, l: [
      contacto?.telefono ? `Tel. ${contacto.telefono}` : null,
      contacto?.email ?? null,
      contacto?.documento ? `${contacto.documento.etiqueta}: ${contacto.documento.valor}` : null,
      contacto?.direccionCliente ?? null,
    ] },
    { e: hayObra ? 'OBRA' : 'PRESUPUESTO', n: hayObra ? d.obra : codigo, l: [
      hayObra ? (contacto?.direccionObra || contacto?.direccionCliente || null) : null,
      etapa ?? `Válido hasta el ${venceEl}`,
    ] },
    { e: 'CONDICIONES', n: `Seña ${PCT_ANTICIPO}%`, l: ['Resto según avance', `Validez ${validez} ${validez === 1 ? 'día' : 'días'}`] },
  ].map((p, i) => ({
    ...p,
    nr: partir(p.n, F_NORMAL + 1, anchos[i] - 22, bold).slice(0, 2),
    lr: p.l.filter((x): x is string => !!x).flatMap((x) => partir(x, F_TXT - 0.5, anchos[i] - 22)),
  }))
  const altoPartes = 30 + Math.max(...partes.map((p) => p.nr.length * 12 + p.lr.length * 13.5)) + 2
  let xp = M
  partes.forEach((p, i) => {
    caja(xp, y, anchos[i], altoPartes, { borde: LINEA, r: 8 })
    espaciado(p.e, xp + 11, y - 14, F_MINI, GRIS)
    let yy = y - 27
    for (const r of p.nr) { texto(r, xp + 11, yy, F_NORMAL + 1, bold, OSCURO); yy -= 12 }
    yy -= 1
    for (const r of p.lr) { texto(r, xp + 11, yy, F_TXT - 0.5, font, TEXTO); yy -= 13.5 }
    xp += anchos[i] + gap
  })
  y -= altoPartes + 24

  // ---------- Título y descripción ----------
  if (!soloPagos) { espaciado(hayObra ? 'NOMBRE DE LA OBRA' : 'TRABAJO', M, y + 2, F_MINI, GRIS); y -= 16 }
  for (const r of partir(soloPagos ? `Informe de pagos · ${d.titulo}` : d.titulo, F_GRANDE, CW, bold)) { lugar(22); texto(r, M, y, F_GRANDE, bold, OSCURO); y -= 20 }
  // "Usted ha solicitado cotización para": qué se va a hacer, en un recuadro.
  if (d.descripcion?.trim() && !soloPagos) {
    const rs = partir(d.descripcion.trim(), F_TIT + 0.5, CW - 30)
    const alto = 32 + rs.length * 16
    lugar(alto + 10)
    y -= 4
    caja(M, y, CW, alto, { fondo: GRIS_CLARO, r: 8 })
    caja(M, y, 3, alto, { fondo: NARANJA, r: 1.5 })
    // Mismo estilo que los títulos de sección (mayúsculas espaciadas), en el naranja de la raya.
    espaciado('USTED HA SOLICITADO COTIZACIÓN PARA', M + 15, y - 16, F_MINI + 0.6, NARANJA_OSC)
    let yy = y - 33
    for (const r of rs) { texto(r, M + 15, yy, F_TIT + 0.5, font, OSCURO); yy -= 16 }
    y -= alto + 6
  }
  // "Lo que ganás con este trabajo": cada beneficio con un tilde verde.
  const beneficios = soloPagos ? [] : (d.beneficios ?? []).filter((b) => b.titulo?.trim())
  if (beneficios.length) {
    y -= 10
    lugar(60)
    titulo('Lo que ganás con este trabajo')
    for (const b of beneficios) {
      const rd = b.descripcion?.trim() ? partir(b.descripcion.trim(), F_TXT, CW - 26) : []
      lugar(16 + rd.length * 13.5)
      icono(M + 7, y + 3.5, 'ok', 7)
      texto(b.titulo.trim(), M + 22, y, F_TIT, bold, OSCURO); y -= 14
      for (const r of rd) { texto(r, M + 22, y, F_TXT, font, TEXTO); y -= 13.5 }
      y -= 7
    }
  }
  y -= 8

  // ---------- Cifras principales ----------
  const aPagarHoy = estado ? totalAPagarHoy(estado) : 0
  if (estado) {
    const pctPagado = estado.totalActualizado > 0 ? Math.round(Math.min(1, estado.cobrado / estado.totalActualizado) * 100) : 0
    tarjetas([
      { e: 'TOTAL DE LA OBRA', v: moneda(estado.totalActualizado), s: estado.modificaciones.length ? 'Con modificaciones' : 'Presupuesto aceptado' },
      { e: 'YA PAGASTE', v: moneda(estado.cobrado), s: `${pctPagado}% del total`, color: estado.cobrado > 0 ? VERDE : OSCURO },
      aPagarHoy > 0.5
        ? { e: 'A PAGAR HOY', v: moneda(aPagarHoy), s: estado.gastoExtraPendiente > 0.5 ? 'Obra + gastos a reintegrar' : 'Según el avance de la obra', destacada: 'naranja' }
        : { e: 'A PAGAR HOY', v: moneda(0), s: 'Estás al día', destacada: 'verde' },
    ])
    y -= 8
  } else {
    tarjetas([
      { e: 'TOTAL DEL PRESUPUESTO', v: moneda(d.total), s: 'Precio final', destacada: 'naranja' },
      { e: `SEÑA PARA CONFIRMAR (${PCT_ANTICIPO}%)`, v: moneda(Math.round(d.total * PCT_ANTICIPO) / 100), s: 'Reserva la fecha y los materiales' },
      { e: 'VÁLIDO HASTA', v: venceEl, s: `${validez} ${validez === 1 ? 'día' : 'días'} desde la emisión` },
    ])
    y -= 14
  }

  // ---------- Botón "Pagar" (página de pago del cliente) ----------
  if (opciones.linkPago && (!estado || aPagarHoy > 0.5)) {
    // Botón bien visible: verde con halo, ícono $ y una píldora naranja con el monto.
    const alto = 52
    const VERDE_BTN = rgb(0.122, 0.616, 0.361)
    const montoBtn = estado ? aPagarHoy : Math.round(d.total * PCT_ANTICIPO) / 100
    lugar(alto + 18)
    y -= 4
    caja(M - 4, y + 4, CW + 8, alto + 8, { fondo: VERDE_SUAVE, borde: VERDE_CLARO, r: 16 })
    caja(M, y, CW, alto, { fondo: VERDE_BTN, r: 13 })
    // ícono: círculo blanco con $
    const cx = M + 30, cy = y - alto / 2
    page.drawCircle({ x: cx, y: cy, size: 15, color: BLANCO })
    texto('$', cx - ancho('$', 17, bold) / 2, cy - 6, 17, bold, VERDE_BTN)
    espaciado(estado ? 'PAGAR AHORA' : `PAGAR LA SEÑA (${PCT_ANTICIPO}%)`, M + 54, y - 22, 14, BLANCO)
    texto(estado ? 'Tocá este botón para pagar ahora (transferencia o efectivo)' : 'Tocá este botón para pagar la seña y aceptar el presupuesto', M + 54, y - 37, F_TXT, font, rgb(0.86, 0.96, 0.9))
    // píldora naranja con el monto y la flecha
    const txtPill = `${moneda(montoBtn)}  >`
    const wPill = ancho(txtPill, 13, bold) + 30
    caja(M + CW - 10 - wPill, y - 10, wPill, alto - 20, { fondo: NARANJA, r: (alto - 20) / 2 })
    texto(txtPill, M + CW - 10 - wPill + 15, cy - 4.5, 13, bold, BLANCO)
    const anotacion = pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [M - 4, y - alto - 4, M + CW + 4, y + 4], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of(opciones.linkPago) },
    }))
    page.node.addAnnot(anotacion)
    y -= alto + 22
  }

  // ---------- Cómo se paga (antes de aceptar) ----------
  // Explica por qué el botón pide menos que el total: la seña hoy y el resto según avance.
  if (!estado && d.total > 0) {
    const sena = Math.round(d.total * PCT_ANTICIPO) / 100
    const resto = Math.max(0, Math.round((d.total - sena) * 100) / 100)
    const nota = partir(`Hoy pagás la seña del ${PCT_ANTICIPO}% (${moneda(sena)}) para aceptar el presupuesto y reservar la fecha y los materiales. El ${100 - PCT_ANTICIPO}% restante (${moneda(resto)}) se paga a medida que avanza la obra, hasta completar el total.`, F_TXT - 0.5, CW - 28)
    const altoCaja = 112 + nota.length * 13
    lugar(altoCaja + 40)
    titulo('Cómo se paga')
    caja(M, y + 4, CW, altoCaja, { fondo: AVISO_FONDO, borde: AVISO_BORDE, r: 10 })
    const yNodo = y - 26
    const margen = 70
    const pasoX = (CW - 2 * margen) / 2
    const xDe = (i: number) => M + margen + i * pasoX
    page.drawLine({ start: { x: xDe(0), y: yNodo }, end: { x: xDe(2), y: yNodo }, thickness: 3, color: LINEA })
    const pasos: { estado: 'pendiente' | 'futuro'; t: string; sub: string; monto: string; est: string }[] = [
      { estado: 'pendiente', t: `Seña ${PCT_ANTICIPO}%`, sub: 'Hoy, para aceptar', monto: moneda(sena), est: 'Pagás ahora' },
      { estado: 'futuro', t: 'Durante la obra', sub: 'Según el avance', monto: `+ hasta ${moneda(resto)}`, est: 'Más adelante' },
      { estado: 'futuro', t: 'Al finalizar', sub: 'Se completa el 100%', monto: `Total ${moneda(d.total)}`, est: 'Más adelante' },
    ]
    pasos.forEach((p, i) => {
      const x = xDe(i)
      if (p.estado === 'futuro') page.drawCircle({ x, y: yNodo, size: 10, color: BLANCO, borderColor: GRIS_CAJA, borderWidth: 1.6 })
      else { page.drawCircle({ x, y: yNodo, size: 12.5, color: BLANCO }); icono(x, yNodo, 'pendiente', 10) }
      const centro = (t: string, yy: number, size: number, f: PDFFont, color: RGB) => texto(t, x - ancho(t, size, f) / 2, yy, size, f, color)
      let yy = yNodo - 24
      centro(p.t, yy, F_TXT - 0.5, bold, OSCURO); yy -= 12.5
      centro(p.sub, yy, F_TXT - 1.5, font, GRIS); yy -= 12
      centro(p.monto, yy - 1, F_CHICO, bold, OSCURO); yy -= 11
      centro(p.est, yy - 1, F_CHICO + 0.5, bold, p.estado === 'pendiente' ? NARANJA_OSC : GRIS)
    })
    let yn = yNodo - 86
    for (const r of nota) { texto(r, M + 14, yn, F_TXT - 0.5, font, rgb(0.48, 0.29, 0.03)); yn -= 13 }
    y -= altoCaja + 18
  }

  // ---------- Qué vas a disfrutar (soluciones) ----------
  if (soluciones.length) {
    lugar(60)
    titulo('Qué vas a disfrutar')
    for (const sol of soluciones) {
      const tit = partir(sol.titulo, F_TIT, CW - 46, bold)
      const desc = partir(sol.descripcion, F_TXT, CW - 46)
      const alto = tit.length * 15 + desc.length * 14 + 16
      lugar(alto + 6)
      caja(M, y + 8, CW, alto, { borde: LINEA, r: 8 })
      icono(M + 17, y - 4, 'ok')
      let yy = y - 6
      for (const r of tit) { texto(r, M + 32, yy, F_TIT, bold, OSCURO); yy -= 15 }
      for (const r of desc) { texto(r, M + 32, yy, F_TXT, font, TEXTO); yy -= 14 }
      y -= alto + 6
    }
    y -= 12
  }

  // ---------- Detalle de ítems ----------
  const xImp = M + CW - 4
  const xDescr = M + 30
  let ahorro = 0
  if (!soloPagos) {
  const anchoDescr = CW - 30 - 120
  const resumido = d.resumenDoc?.modo === 'resumido' ? d.resumenDoc : null
  // El título va con el comienzo del detalle (en el resumido, con su primer texto).
  lugar(resumido ? 170 : 60)
  titulo(estado ? 'Presupuesto aceptado' : 'Detalle del presupuesto')
  let numero = 0
  let sumaNeta = 0
  let sumaBruta = 0
  for (const g of agruparPorTipo(d.items)) {
    lugar(44)
    if (resumido) {
      // Resumido: un texto por parte, sin precio por ítem; el total de la sección si se eligió.
      for (const it of g.items) { sumaNeta += importeNeto(it); sumaBruta += importeBruto(it) }
      const partes = partesConItems(resumido, g.clave, g.items, d.items).filter((p) => p.items.length)
      const armar = (p: (typeof partes)[number]) => ({
        tit: partes.length > 1 && p.nombre.trim() ? partir(p.nombre.trim(), F_TIT, CW - 8, bold) : [],
        parrafos: p.texto.trim() ? p.texto.trim().split(/\n+/).flatMap((par) => partir(par, F_TXT, CW - 8)) : [],
        incluye: incluyeDe(p, resumido).map((t) => partir(t, F_TXT - 0.5, CW - 30)),
      })
      // El título de la sección no queda solo al pie de la hoja: va con el comienzo de su texto.
      const primera = partes[0] ? armar(partes[0]) : null
      lugar(30 + (primera ? primera.tit.length * 15 + Math.min(primera.parrafos.length, 3) * 14 + (primera.incluye.length ? 30 : 0) : 0))
      espaciado(g.titulo.toUpperCase(), M + 2, y, F_MINI, NARANJA)
      if (resumido.subtotales) derecha(moneda(totalItems(g.items)), xImp, y - 1, F_NORMAL + 0.5, bold, OSCURO)
      y -= 8
      linea(M, y, M + CW, 0.6, LINEA_SUAVE)
      y -= 16
      for (const p of partes) {
        const { tit, parrafos, incluye } = armar(p)
        lugar(tit.length * 15 + Math.min(parrafos.length, 3) * 14 + 10)
        for (const r of tit) { texto(r, M + 2, y, F_TIT, bold, OSCURO); y -= 15 }
        for (const r of parrafos) { lugar(14); texto(r, M + 2, y, F_TXT, font, TEXTO); y -= 14 }
        // "Incluye": uno abajo del otro, con un tilde verde.
        if (incluye.length) {
          y -= 4
          lugar(14 + incluye[0].length * 13)
          espaciado('INCLUYE', M + 2, y, F_MINI, GRIS)
          y -= 15
          for (const renglones of incluye) {
            lugar(renglones.length * 13 + 4)
            icono(M + 8, y + 3, 'ok', 5)
            renglones.forEach((r) => { texto(r, M + 20, y, F_TXT - 0.5, font, OSCURO); y -= 13 })
            y -= 3
          }
        }
        y -= 10
      }
      continue
    }
    espaciado(g.titulo.toUpperCase(), M + 2, y, F_MINI, NARANJA)
    y -= 14
    for (const it of g.items) {
      numero++
      const { titulo: tit, detalle } = partirDescripcion(it.descripcion)
      const renglonesTit = partir(tit, F_TIT, anchoDescr, bold)
      const renglonesDet = detalle ? partir(detalle, F_TXT - 0.5, anchoDescr) : []
      const alto = renglonesTit.length * 15 + renglonesDet.length * 13.5 + 11 + 12
      lugar(alto)
      const neto = importeNeto(it)
      const bruto = importeBruto(it)
      const pct = pctItem(it)
      sumaNeta += neto
      sumaBruta += bruto
      // número en un cuadradito naranja suave
      caja(M + 2, y + 9, 17, 17, { fondo: NARANJA_SUAVE, r: 4.5 })
      const nTxt = String(numero).padStart(2, '0')
      texto(nTxt, M + 2 + (17 - ancho(nTxt, F_CHICO, bold)) / 2, y - 3.5, F_CHICO, bold, NARANJA_OSC)
      let yy = y
      for (const r of renglonesTit) { texto(r, xDescr, yy, F_TIT, bold, OSCURO); yy -= 15 }
      for (const r of renglonesDet) { texto(r, xDescr, yy + 0.5, F_TXT - 0.5, font, GRIS); yy -= 13.5 }
      const cuenta = `${Number(it.cantidad).toLocaleString('es-AR')} × ${moneda(it.precio_unitario)}`
      texto(cuenta, xDescr, yy, F_CHICO, font, GRIS)
      let xPill = xDescr + ancho(cuenta, F_CHICO) + 5
      if (pct > 0) {
        const pTxt = `${formatoPct(pct)}% de descuento`
        const wPill = ancho(pTxt, F_MINI, bold) + 9
        caja(xPill, yy + 7.3, wPill, 9.6, { fondo: NARANJA_SUAVE, r: 4.8 })
        texto(pTxt, xPill + 4.5, yy - 0.2, F_MINI, bold, NARANJA_OSC)
        xPill += wPill + 4
      }
      // Obra llevada por ítems: cuánto avanzó cada uno.
      const avIt = estado?.avanceItems && it.id != null ? estado.avanceItems[it.id] : undefined
      if (avIt != null) {
        const av = Math.round(avIt)
        const aTxt = av >= 100 ? 'Terminado' : `Avance ${av}%`
        const wA = ancho(aTxt, F_MINI, bold) + 9
        caja(xPill, yy + 7.3, wA, 9.6, { fondo: av >= 100 ? VERDE_SUAVE : NARANJA_SUAVE, r: 4.8 })
        texto(aTxt, xPill + 4.5, yy - 0.2, F_MINI, bold, av >= 100 ? VERDE : NARANJA_OSC)
      }
      derecha(moneda(neto), xImp, y, F_NORMAL + 0.5, bold, OSCURO)
      if (pct > 0) {
        const tachado = moneda(bruto)
        derecha(tachado, xImp, y - 13, F_CHICO, font, GRIS)
        linea(xImp - ancho(tachado, F_CHICO), y - 10.5, xImp, 0.6, GRIS)
      }
      y -= alto
      linea(M, y + 11, M + CW, 0.6, LINEA_SUAVE)
    }
    y -= 4
  }
  y -= 6

  // ---------- Totales (caja negra) ----------
  ahorro = Math.round((sumaBruta - d.total) * 100) / 100
  const totalCaja = cajaNegra(
    ahorro > 0.5 ? [{ t: 'Subtotal', v: moneda(sumaBruta) }, { t: 'Te ahorrás (descuentos)', v: `- ${moneda(ahorro)}`, verde: true }]
      : Math.abs(sumaNeta - d.total) > 0.5 ? [{ t: 'Subtotal', v: moneda(sumaNeta) }, { t: 'Ajuste', v: conSigno(d.total - sumaNeta) }] : [],
    estado ? 'TOTAL ACEPTADO' : 'TOTAL', moneda(d.total),
  )
  // Formas de pago, a la izquierda de la caja del total.
  const formas = d.formasPago
  if (formas && formas.medios.length) {
    const anchoF = CW - 270 - 18
    const notaF = formas.nota ? partir(formas.nota, F_TXT - 0.5, anchoF - 24) : []
    const altoF = Math.max(totalCaja.alto, 44 + notaF.length * 13.5)
    caja(M, totalCaja.arriba, anchoF, altoF, { borde: LINEA, r: 9 })
    espaciado('FORMAS DE PAGO', M + 12, totalCaja.arriba - 15, F_MINI, GRIS)
    let yf = totalCaja.arriba - 30
    for (const r of partir(textoMedios(formas), F_NORMAL, anchoF - 24, bold)) { texto(r, M + 12, yf, F_NORMAL, bold, OSCURO); yf -= 12 }
    for (const r of notaF) { texto(r, M + 12, yf, F_TXT - 0.5, font, TEXTO); yf -= 13.5 }
    if (altoF > totalCaja.alto) y -= altoF - totalCaja.alto
  }
  y -= 6

  }

  if (estado) {
    // ---------- Modificaciones durante la obra ----------
    if (estado.modificaciones.length > 0) {
      lugar(90)
      titulo(soloPagos ? 'Total de la obra' : 'Modificaciones durante la obra')
      if (!soloPagos) for (const r of partir('El presupuesto de arriba se mantiene tal como fue aceptado. Estos son los cambios registrados después:', F_TXT, CW)) { texto(r, M, y, F_TXT, font, GRIS); y -= 14 }
      y -= 6
      const anchoConc = CW - 30 - 120
      if (!soloPagos) estado.modificaciones.forEach((m, iMod) => {
        const { antes, ahora: ahoraTxt } = antesYAhora(m, moneda)
        const dto = descuentoAgregado(m)
        const ahora = dto ? null : ahoraTxt
        const renglones: { t: string; size: number; f: PDFFont; color: RGB }[] = [
          ...partir(m.descripcion, F_TIT, anchoConc, bold).map((t) => ({ t, size: F_TIT, f: bold, color: OSCURO })),
          { t: `${fechaCorta(m.fecha)} · ${etiquetaModificacion(m)}`, size: F_CHICO, f: font, color: GRIS },
          ...(antes ? partir(`Antes: ${antes}`, F_TXT - 0.5, anchoConc).map((t) => ({ t, size: F_TXT - 0.5, f: font, color: GRIS })) : []),
          ...(ahora ? partir(`Ahora: ${ahora}`, F_TXT - 0.5, anchoConc).map((t) => ({ t, size: F_TXT - 0.5, f: font, color: TEXTO })) : []),
          ...(m.motivo ? partir(`Motivo: ${m.motivo}`, F_TXT - 0.5, anchoConc).map((t) => ({ t, size: F_TXT - 0.5, f: font, color: GRIS })) : []),
        ]
        const alto = renglones.reduce((s, r) => s + r.size + 3, 0) + 12 + (dto ? 12 : 0)
        // el último cambio va en la misma página que su caja de total
        lugar(alto + (iMod === estado.modificaciones.length - 1 ? 92 : 0))
        caja(M + 2, y + 9, 17, 17, { fondo: m.importe < 0 ? VERDE_SUAVE : NARANJA_SUAVE, r: 4.5 })
        const signo = m.importe < 0 ? '-' : '+'
        texto(signo, M + 2 + (17 - ancho(signo, F_NORMAL, bold)) / 2, y - 3.5, F_NORMAL, bold, m.importe < 0 ? VERDE : NARANJA_OSC)
        derecha(m.importe === 0 ? moneda(0) : conSigno(m.importe), xImp, y, F_NORMAL + 0.5, bold, m.importe < 0 ? VERDE : OSCURO)
        let yy = y
        for (const r of renglones) { texto(r.t, xDescr, yy, r.size, r.f, r.color); yy -= r.size + 3 }
        if (dto) {
          // Igual que los ítems: "1 × $ lista" + pastilla de descuento, y el bruto tachado.
          yy -= 1
          const cuenta = `${dto.cantidad.toLocaleString('es-AR')} × ${moneda(dto.lista)}`
          texto(cuenta, xDescr, yy, F_CHICO, font, GRIS)
          const xPill = xDescr + ancho(cuenta, F_CHICO) + 5
          if (dto.pct > 0) {
          const pTxt = `${formatoPct(dto.pct)}% de descuento`
          const wPill = ancho(pTxt, F_MINI, bold) + 9
          caja(xPill, yy + 7.3, wPill, 9.6, { fondo: NARANJA_SUAVE, r: 4.8 })
          texto(pTxt, xPill + 4.5, yy - 0.2, F_MINI, bold, NARANJA_OSC)
          const tachado = moneda(dto.bruto)
          derecha(tachado, xImp, y - 13, F_CHICO, font, GRIS)
          const wT = ancho(tachado, F_CHICO)
          linea(xImp - wT, y - 10.5, xImp, 0.6, GRIS)
          }
        }
        y -= alto
        linea(M, y + 11, M + CW, 0.6, LINEA_SUAVE)
      })
      y -= 8
      const ahorroMods = ahorroModificaciones(estado.modificaciones)
      cajaNegra([
        { t: 'Total original aceptado', v: moneda(estado.totalOriginal) },
        ...(ahorroMods > 0.5
          ? [{ t: 'Modificaciones', v: conSigno(estado.totalCambios + ahorroMods) }, { t: 'Te ahorrás (descuentos)', v: `- ${moneda(ahorroMods)}`, verde: true }]
          : [{ t: 'Modificaciones', v: conSigno(estado.totalCambios), verde: estado.totalCambios < 0 }]),
      ], 'TOTAL ACTUALIZADO', moneda(estado.totalActualizado))
      // Ahorro de todo: el del presupuesto aceptado más el de los extras.
      if (ahorroMods > 0.5 && ahorro > 0.5) {
        derecha(`En total te ahorrás ${moneda(ahorro + ahorroMods)} con descuentos`, M + CW, y - 2, F_TXT - 0.5, bold, VERDE)
        y -= 20
      }
      y -= 6
    }

    // ---------- Pagos recibidos ----------
    lugar(60)
    titulo('Pagos recibidos')
    if (estado.pagos.length === 0) {
      texto('Todavía no registramos pagos.', M, y, F_NORMAL, font, GRIS); y -= 24
    } else {
      for (const p of estado.pagos) {
        lugar(26)
        icono(M + 10, y + 0.5, 'ok', 6.5)
        const medio = (p.medio ?? '').replace('_', ' ').replace(/^./, (c) => c.toUpperCase())
        texto(`Pago recibido${medio ? ` · ${medio}` : ''}`, M + 24, y + 3, F_NORMAL, bold, OSCURO)
        texto(partir([fechaCorta(p.fecha), p.referencia].filter(Boolean).join(' · '), F_CHICO, CW - 170)[0] ?? '', M + 24, y - 8, F_CHICO, font, GRIS)
        derecha(moneda(p.monto), xImp, y - 2, F_NORMAL + 0.5, bold, VERDE)
        y -= 26
        linea(M, y + 11, M + CW, 0.6, LINEA_SUAVE)
      }
      y -= 2
      derecha(`Total pagado  ${moneda(estado.cobrado)}`, xImp, y, F_NORMAL, bold, VERDE); y -= 26
    }

    // ---------- Cuánto corresponde hoy ----------
    // Una sola cuenta (la misma que la app): seña + el resto de cada ítem según su avance.
    const msg = mensajeEstado(estado, moneda)
    // La seña cubre el trabajo hasta su monto; si lo hecho la supera, se paga la diferencia.
    const hecho = estado.trabajoHecho
    const porAvance = Math.max(0, estado.corresponde - estado.anticipo)
    lugar(170)
    titulo('Cuánto corresponde hoy')
    tarjetas([
      { e: `SEÑA ${PCT_ANTICIPO}%`, v: moneda(estado.anticipo), s: 'Al confirmar el trabajo' },
      { e: 'TRABAJO HECHO', v: moneda(hecho), s: porAvance > 0.5 ? `Supera la seña en ${moneda(porAvance)}` : `Obra al ${estado.avance}% · lo cubre la seña` },
      aPagarHoy > 0.5
        ? { e: 'A PAGAR HOY', v: moneda(aPagarHoy), s: `Ya pagaste ${moneda(estado.cobrado)}`, destacada: 'naranja' }
        : { e: 'A PAGAR HOY', v: moneda(0), s: 'Estás al día', destacada: 'verde' },
    ])
    if (estado.gastoExtraPendiente > 0.5) { texto(`Incluye ${moneda(estado.gastoExtraPendiente)} de gastos a reintegrar (detalle más abajo).`, M, y + 2, F_CHICO, font, GRIS); y -= 14 }
    // Mensaje (aviso naranja o verde)
    const ok = msg.tono === 'ok'
    const rMsg = partir(`${msg.titulo}. ${msg.detalle}`.replace(/\.\.\s/, '. '), F_TXT, CW - 44)
    const altoMsg = 16 + rMsg.length * 14
    lugar(altoMsg + 8)
    caja(M, y, CW, altoMsg, { fondo: ok ? VERDE_SUAVE : AVISO_FONDO, borde: ok ? rgb(0.78, 0.89, 0.83) : AVISO_BORDE, r: 8 })
    icono(M + 17, y - 13, ok ? 'ok' : 'pendiente')
    let ym = y - 15.5
    rMsg.forEach((r, i) => {
      // el título (primera frase) va en negrita
      if (i === 0 && r.startsWith(win(msg.titulo))) {
        const t1 = win(msg.titulo) + '.'
        texto(t1, M + 32, ym, F_TXT, bold, ok ? VERDE : NARANJA_OSC)
        texto(r.slice(t1.length), M + 32 + ancho(t1, F_TXT, bold), ym, F_TXT, font, ok ? VERDE : NARANJA_OSC)
      } else texto(r, M + 32, ym, F_TXT, font, ok ? VERDE : NARANJA_OSC)
      ym -= 14
    })
    y -= altoMsg + 22

    // ---------- Detalle del avance (por ítem) ----------
    if (estado.detalleAvance && estado.detalleAvance.length) {
      const det = estado.detalleAvance
      lugar(60 + Math.min(det.length, 3) * 22)
      titulo('Detalle del avance')
      const xValor = M + CW - 190, xAvance = M + CW - 150, xSuma = M + CW
      espaciado('ÍTEM', M + 2, y, F_MINI, GRIS)
      espaciadoDer('VALOR', xValor, y, F_MINI)
      espaciado('AVANCE', xAvance, y, F_MINI, GRIS)
      espaciadoDer('HECHO', xSuma, y, F_MINI)
      y -= 8
      linea(M, y, M + CW, 0.6, LINEA)
      y -= 15
      for (const it of det) {
        const rr = partir(it.descripcion || 'Ítem', F_TXT, xValor - M - 70, bold).slice(0, 2)
        const alto = rr.length * 13 + 9
        lugar(alto + 4)
        rr.forEach((r, i) => texto(r, M + 2, y - i * 13, F_TXT, bold, OSCURO))
        derecha(moneda(it.valor), xValor, y, F_CHICO + 0.5, font, GRIS)
        const fin = it.avance >= 100
        const porUnidad = it.cantidad > 1 && Number.isInteger(it.cantidad) && it.cantidad <= 50
        const tAv = fin ? 'Terminado' : porUnidad ? `${Math.round(it.cantidad * it.avance / 100)} de ${it.cantidad}` : `${Math.round(it.avance)}%`
        barra(xAvance, y - 1, 40, it.avance / 100, fin ? VERDE : NARANJA, 4)
        texto(tAv, xAvance + 46, y, F_CHICO + 0.5, bold, fin ? VERDE : it.avance > 0 ? NARANJA_OSC : GRIS)
        derecha(moneda(it.hecho), xSuma, y, F_NORMAL, bold, it.hecho > 0.5 ? OSCURO : GRIS)
        y -= alto
        linea(M, y + 6, M + CW, 0.5, LINEA_SUAVE)
        y -= 6
      }
      lugar(40)
      const sumaDet = det.reduce((t, x) => t + x.hecho, 0)
      texto('Trabajo hecho', M + 2, y - 2, F_NORMAL, bold, OSCURO)
      derecha(moneda(sumaDet), xSuma, y - 2, F_NORMAL + 0.5, bold, OSCURO)
      y -= 20
      for (const r of partir(`La seña (${moneda(estado.anticipo)}) cubre el trabajo hasta ese monto. Cuando lo hecho la supera, se paga la diferencia, hasta completar el total del trabajo.`, F_CHICO + 0.5, CW)) { texto(r, M + 2, y, F_CHICO + 0.5, font, GRIS); y -= 12 }
      y -= 14
    }

    // ---------- Línea de pagos (en plata, de $ 0 al total) ----------
    lugar(150)
    titulo('Línea de pagos')
    {
      const total = Math.max(1, estado.totalActualizado)
      const restoFinal = Math.max(0, estado.totalActualizado - estado.corresponde)
      // Barra: seña (naranja) + avance (naranja claro) sobre el total; marca de lo pagado.
      const yb = y - 16, hb = 12
      espaciado(`PAGADO ${moneda(estado.cobrado)}`.toUpperCase(), Math.min(M + CW - 120, M + CW * Math.min(1, estado.cobrado / total) - 4), y, F_MINI, VERDE)
      caja(M, yb + hb, CW, hb, { fondo: LINEA, r: hb / 2 })
      const wS = CW * Math.min(1, estado.anticipo / total)
      const wA = CW * Math.min(1, porAvance / total)
      if (wS > 0) caja(M, yb + hb, wS, hb, { fondo: NARANJA, r: hb / 2 })
      if (wA > 1) caja(M + wS - hb / 2, yb + hb, wA + hb / 2, hb, { fondo: rgb(0.949, 0.651, 0.369), r: hb / 2 })
      if (wS > 0 && wA > 1) caja(M + wS - hb, yb + hb, hb, hb, { fondo: NARANJA, r: 0 })
      const xPag = M + CW * Math.min(1, estado.cobrado / total)
      page.drawLine({ start: { x: xPag, y: yb + hb + 4 }, end: { x: xPag, y: yb - 4 }, thickness: 1.6, color: VERDE })
      texto('$ 0', M, yb - 13, F_MINI + 0.5, font, GRIS)
      derecha(`100% = ${moneda(estado.totalActualizado)}`, M + CW, yb - 13, F_MINI + 0.5, bold, GRIS)
      y = yb - 28
      // Tres pasos: seña · por avance (hoy) · al terminar
      const faltaSena = Math.max(0, estado.anticipo - estado.cobrado)
      const pasos: { e: string; v: string; s: string; color: RGB; tono: RGB }[] = [
        { e: `1 · SEÑA ${PCT_ANTICIPO}%`, v: moneda(estado.anticipo), s: faltaSena > 0.5 ? `Falta ${moneda(faltaSena)}` : 'Pagada', color: NARANJA, tono: faltaSena > 0.5 ? NARANJA_OSC : VERDE },
        { e: '2 · POR AVANCE (HOY)', v: `+ ${moneda(porAvance)}`, s: porAvance > 0.5 ? `lo hecho supera la seña` : `hecho ${moneda(hecho)}: lo cubre la seña`, color: rgb(0.949, 0.651, 0.369), tono: GRIS },
        { e: estado.terminada ? '3 · OBRA FINALIZADA' : '3 · AL TERMINAR', v: `+ ${moneda(restoFinal)}`, s: estado.terminada ? 'Obra terminada' : 'El resto, con la obra al 100%', color: LINEA, tono: GRIS },
      ]
      const gap = 8, w = (CW - gap * 2) / 3, h = 50
      lugar(h + 6)
      pasos.forEach((ps, i) => {
        const x = M + i * (w + gap)
        caja(x, y, w, h, { fondo: GRIS_CLARO, r: 8 })
        caja(x, y, 3, h, { fondo: ps.color, r: 1.5 })
        espaciado(ps.e, x + 11, y - 14, F_MINI, GRIS)
        texto(ps.v, x + 11, y - 30, F_NORMAL + 2, bold, OSCURO)
        texto(partir(ps.s, F_CHICO, w - 20)[0] ?? '', x + 11, y - 42, F_CHICO, bold, ps.tono)
      })
      y -= h + 18
    }
    y -= 6

    // ---------- Gastos a reintegrar ----------
    if (estado.gastosExtra.length > 0) {
      lugar(70)
      titulo('Gastos a reintegrar')
      for (const r of partir('Materiales que compramos para tu obra y nos devolvés aparte del presupuesto. Los pendientes se suman al total a pagar; los ya reintegrados, no.', F_TXT, CW)) { texto(r, M, y, F_TXT, font, GRIS); y -= 14 }
      y -= 8
      const anchoG = CW - 30 - 170
      for (const g of estado.gastosExtra) {
        const rr = partir(g.descripcion || 'Gasto', F_TIT, anchoG, bold)
        const nComp = conComprobante.indexOf(g)
        const extra = links[g.id] ? 17 : nComp >= 0 ? 11 : 0
        const alto = Math.max(rr.length * 15 + 11 + extra, 22) + 12
        lugar(alto)
        icono(M + 10, y + 0.5, g.devuelto ? 'ok' : 'pendiente')
        let yy = y + 3
        for (const r of rr) { texto(r, M + 24, yy, F_TIT, bold, OSCURO); yy -= 15 }
        texto(fechaCorta(g.fecha), M + 24, yy + 0.5, F_CHICO, font, GRIS); yy -= 10
        if (nComp >= 0) texto(`Comprobante N.º ${nComp + 1}: adjunto al final del documento`, M + 24, yy, F_CHICO, font, NARANJA_OSC)
        if (links[g.id]) boton('Descargar factura', links[g.id], M + 24, yy - 4)
        derecha(moneda(g.importe), xImp - 84, y + 3, F_NORMAL + 0.5, bold, OSCURO)
        derecha(g.devuelto ? 'Reintegrado' : 'Pendiente', xImp, y + 3, F_CHICO, bold, g.devuelto ? VERDE : NARANJA_OSC)
        derecha(g.devuelto ? 'no suma' : 'suma al total', xImp, y - 7, F_CHICO, font, GRIS)
        y -= alto
        linea(M, y + 11, M + CW, 0.6, LINEA_SUAVE)
      }
      if (estado.gastoExtraPendiente > 0.5) { y -= 2; derecha(`Pendiente de reintegro  ${moneda(estado.gastoExtraPendiente)}`, xImp, y, F_NORMAL, bold, NARANJA_OSC); y -= 14 }
      y -= 14
    }

  }

  // ---------- Formas de uso y recomendaciones (opcional, por presupuesto) ----------
  const recos = soloPagos ? [] : lineasRecomendaciones(d.recomendaciones)
  if (recos.length) {
    lugar(70)
    titulo('Formas de uso y recomendaciones')
    for (const item of recos) {
      const rr = partir(item, F_TXT + 0.5, CW - 18)
      lugar(rr.length * 14.5 + 5)
      page.drawCircle({ x: M + 4, y: y + 2.6, size: 1.9, color: NARANJA })
      for (const r of rr) { texto(r, M + 14, y, F_TXT + 0.5, font, TEXTO); y -= 14.5 }
      y -= 4
    }
    y -= 14
  }

  // ---------- Notas ----------
  const notas = soloPagos ? '' : d.notas?.trim() ?? ''
  if (notas) {
    const rn = partir(notas, F_TIT, CW - 24)
    const altoN = 26 + rn.length * 15.5
    lugar(altoN + 30)
    titulo('Observaciones')
    caja(M, y + 6, CW, altoN, { fondo: GRIS_CLARO, r: 8 })
    let yn = y - 10
    for (const r of rn) { texto(r, M + 12, yn, F_TIT, font, TEXTO); yn -= 15.5 }
    y -= altoN + 14
  }

  // ---------- Condiciones generales (en dos columnas) ----------
  const condiciones = soloPagos ? [] : configActual().presupuestos.condiciones.filter((c) => c.titulo.trim() || c.texto.trim())
  if (condiciones.length) {
    lugar(70)
    titulo('Condiciones generales')
    const colW = (CW - 22) / 2
    const bloques = condiciones.map((c) => ({ t: partir(c.titulo, F_COND + 0.8, colW, bold), r: partir(textoCondicion(c, d.validez_dias), F_COND, colW) }))
    const altoB = (b: { t: string[]; r: string[] }) => b.t.length * 11 + b.r.length * 10 + 7
    for (let i = 0; i < bloques.length; i += 2) {
      const par = bloques.slice(i, i + 2)
      const alto = Math.max(...par.map(altoB))
      lugar(alto)
      par.forEach((b, k) => {
        const x = M + k * (colW + 22)
        let yy = y
        for (const r of b.t) { texto(r, x, yy, F_COND + 0.8, bold, OSCURO); yy -= 11 }
        for (const r of b.r) { texto(r, x, yy, F_COND, font, TEXTO); yy -= 10 }
      })
      y -= alto
    }
  }

  lugar(24)
  y -= 6
  texto(`Documento emitido el ${new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric' })} a las ${new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false })}`, M, y, F_MINI + 0.4, font, GRIS)

  // ---------- Anexo: comprobantes de los gastos a reintegrar ----------
  // Cada comprobante en su página, con encabezado (número, fecha, detalle y
  // monto) y la imagen o el PDF original ajustado al espacio.
  for (let k = 0; k < conComprobante.length; k++) {
    const g = conComprobante[k]
    page = pdf.addPage([W, H]); y = H - M
    if (logo) { const esc = 26 / logo.height; page.drawImage(logo, { x: M, y: y - 22, width: logo.width * esc, height: 26 }) }
    espaciadoDer('ANEXO · COMPROBANTES DE GASTOS', M + CW, y - 6, F_MINI, NARANJA)
    derecha(`Presupuesto ${codigo} · ${d.cliente}`, M + CW, y - 18, F_CHICO, font, GRIS)
    y -= 36
    caja(M, y, CW, 2.2, { fondo: LINEA, r: 1.1 }); caja(M, y, CW * 0.18, 2.2, { fondo: NARANJA, r: 1.1 })
    y -= 22
    espaciado(`COMPROBANTE ${k + 1} DE ${conComprobante.length}`, M, y, F_MINI, NARANJA)
    derecha(moneda(g.importe), M + CW, y - 6, F_GRANDE, bold, OSCURO)
    y -= 15
    for (const r of partir(g.descripcion || 'Gasto', F_NORMAL + 1, CW - 170, bold).slice(0, 2)) { texto(r, M, y, F_NORMAL + 1, bold, OSCURO); y -= 14 }
    texto(`${fechaCorta(g.fecha)} · ${g.devuelto ? 'Reintegrado' : 'Pendiente de reintegro'}`, M, y, F_CHICO + 0.5, bold, g.devuelto ? VERDE : NARANJA_OSC)
    y -= 16
    // Espacio para el comprobante
    const cajaX = M, cajaW = CW, cajaArriba = y, cajaAbajo = PIE + 6
    const cajaH = cajaArriba - cajaAbajo
    const encajar = (w: number, h: number) => {
      const esc = Math.min(cajaW / w, cajaH / h, 1.6)
      return { w: w * esc, h: h * esc, x: cajaX + (cajaW - w * esc) / 2, y: cajaArriba - h * esc }
    }
    try {
      const { data: archivo, error } = await supabase.storage.from('comprobantes').download(g.comprobante!)
      if (error || !archivo) throw error ?? new Error('sin archivo')
      const esPdf = archivo.type === 'application/pdf' || /\.pdf$/i.test(g.comprobante!)
      if (esPdf) {
        const bytes = await archivo.arrayBuffer()
        const origen = await PDFDocument.load(bytes, { ignoreEncryption: true })
        const paginasOrigen = origen.getPageCount()
        const embebidas = await pdf.embedPdf(bytes, Array.from({ length: Math.min(paginasOrigen, 6) }, (_, i) => i))
        embebidas.forEach((emb, i) => {
          if (i > 0) {
            page = pdf.addPage([W, H])
            texto(`Comprobante ${k + 1} · página ${i + 1} de ${Math.min(paginasOrigen, 6)}`, M, H - M, F_CHICO, bold, NARANJA)
          }
          const top = i > 0 ? H - M - 16 : cajaArriba
          const alto = top - cajaAbajo
          const esc = Math.min(cajaW / emb.width, alto / emb.height)
          page.drawPage(emb, { x: cajaX + (cajaW - emb.width * esc) / 2, y: top - emb.height * esc, width: emb.width * esc, height: emb.height * esc })
          page.drawRectangle({ x: cajaX + (cajaW - emb.width * esc) / 2, y: top - emb.height * esc, width: emb.width * esc, height: emb.height * esc, borderColor: LINEA, borderWidth: 0.8 })
        })
      } else {
        const jpg = await imagenAJpeg(archivo)
        const imagen = await pdf.embedJpg(jpg.bytes)
        const r = encajar(jpg.w, jpg.h)
        page.drawImage(imagen, { x: r.x, y: r.y, width: r.w, height: r.h })
        page.drawRectangle({ x: r.x, y: r.y, width: r.w, height: r.h, borderColor: LINEA, borderWidth: 0.8 })
      }
    } catch (e) {
      console.error(e)
      rect(cajaX, cajaArriba - 60, cajaW, 50, GRIS_CLARO)
      texto('No se pudo adjuntar este comprobante. Si lo necesitás, te lo enviamos por separado.', cajaX + 14, cajaArriba - 38, F_NORMAL, font, GRIS)
    }
  }

  // ---------- Pie en todas las páginas ----------
  const paginas = pdf.getPages()
  paginas.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: M + 22 }, end: { x: W - M, y: M + 22 }, thickness: 0.6, color: LINEA })
    p.drawRectangle({ x: M, y: M + 21.3, width: 30, height: 1.6, color: NARANJA })
    p.drawText(win(configActual().empresa.nombre), { x: M, y: M + 9, size: F_CHICO, font: bold, color: OSCURO })
    p.drawText(win(lineaContacto()), { x: M, y: M - 1, size: F_MINI, font, color: GRIS })
    const pag = win(`Página ${i + 1} de ${paginas.length}`)
    p.drawText(pag, { x: W - M - font.widthOfTextAtSize(pag, F_CHICO), y: M + 9, size: F_CHICO, font, color: GRIS })
  })

  const bytes = await pdf.save()
  return new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' })
}

// Genera el PDF y lo comparte por el menú nativo (WhatsApp, mail, etc.).
// Si el equipo no soporta compartir archivos, lo descarga.
export async function compartirPresupuestoPdf(entrada: DatosPdf): Promise<void> {
  const d = await completarDatosDocumento(entrada)
  const blob = await generarPdfPresupuesto(d)
  const nombre = nombreArchivoPresupuesto(d)
  const file = new File([blob], nombre, { type: 'application/pdf' })
  const nav = navigator as Navigator & { canShare?: (data?: { files?: File[] }) => boolean }
  if (navigator.share && nav.canShare && nav.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: `Presupuesto ${codigoPresupuesto(d.id)}`, text: `${d.titulo} — ${d.cliente}` })
    } catch { /* el usuario canceló */ }
    return
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = nombre; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
