import { useEffect, useRef, useState } from 'react'
import { supabase } from './supabase'
import { pedirAsistente } from './asistenteIA'
import MejorarTextoIA from './MejorarTextoIA'

// "¿Qué se va a hacer?" y "Lo que ganás con este trabajo": los ve el cliente en
// el presupuesto ("Usted ha solicitado cotización para…" y los beneficios).
// Se guardan en la obra o, si todavía no hay obra, en el presupuesto.

export type Beneficio = { titulo: string; descripcion: string }

export function normalizarBeneficios(v: unknown): Beneficio[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => ({ titulo: String((x as { titulo?: unknown })?.titulo ?? '').trim(), descripcion: String((x as { descripcion?: unknown })?.descripcion ?? '').trim() })).filter((x) => x.titulo)
}

type Props = { tabla: 'obras' | 'presupuestos'; id: number; titulo: string; items: string[]; soloVer?: boolean }

export default function DescripcionBeneficios({ tabla, id, titulo, items, soloVer = false }: Props) {
  const [desc, setDesc] = useState<string | null>(null)
  const [descEstado, setDescEstado] = useState<'' | 'sin' | 'guardando' | 'ok' | 'error'>('')
  const descGuardada = useRef<string | null>(null)
  const [beneficios, setBeneficios] = useState<Beneficio[]>([])
  const [faltaSql, setFaltaSql] = useState(false)
  const [benEstado, setBenEstado] = useState<'' | 'pensando' | 'guardando' | 'ok' | 'error'>('')
  const [benError, setBenError] = useState('')
  const sqlFase = tabla === 'obras' ? 46 : 47

  useEffect(() => {
    let vigente = true
    void (async () => {
      let r = await supabase.from(tabla).select('descripcion, beneficios').eq('id', id).maybeSingle()
      // Sin el SQL de beneficios no existe la columna: se carga solo la descripción.
      if (r.error) { setFaltaSql(true); r = await supabase.from(tabla).select('descripcion').eq('id', id).maybeSingle() as typeof r }
      if (!vigente) return
      const fila = r.data as { descripcion?: string | null; beneficios?: unknown } | null
      const t = fila?.descripcion ?? ''
      descGuardada.current = t; setDesc(t)
      setBeneficios(normalizarBeneficios(fila?.beneficios))
    })()
    return () => { vigente = false }
  }, [tabla, id])

  async function guardarDesc(texto?: string) {
    const t = (texto ?? desc ?? '').trim()
    if (desc == null || t === (descGuardada.current ?? '').trim()) { if (descEstado === 'sin') setDescEstado(''); return }
    setDescEstado('guardando')
    const { error: fallo } = await supabase.from(tabla).update({ descripcion: t || null }).eq('id', id)
    if (fallo) { console.error(fallo); setDescEstado('error'); return }
    descGuardada.current = t; setDescEstado('ok')
  }
  async function guardarBeneficios(lista = beneficios) {
    if (faltaSql) return
    setBenEstado('guardando')
    const limpia = lista.map((b) => ({ titulo: b.titulo.trim(), descripcion: b.descripcion.trim() })).filter((b) => b.titulo)
    const { error: fallo } = await supabase.from(tabla).update({ beneficios: limpia }).eq('id', id)
    if (fallo) { console.error(fallo); if (/beneficios/.test(fallo.message)) setFaltaSql(true); setBenEstado('error'); return }
    setBenEstado('ok')
  }
  async function redactar() {
    setBenError(''); setBenEstado('pensando')
    try {
      const r = await pedirAsistente<{ beneficios: Beneficio[] }>({ accion: 'beneficios', titulo, descripcion: desc ?? '', items: items.slice(0, 30) })
      if (!r.beneficios?.length) { setBenError('La IA no propuso beneficios. Probá de nuevo.'); setBenEstado(''); return }
      setBeneficios(r.beneficios)
      await guardarBeneficios(r.beneficios)
    } catch (e) {
      const m = (e as Error).message
      setBenError(/desconocida/i.test(m) ? 'Falta publicar la función "asistente-ia" actualizada en Supabase.' : m); setBenEstado('')
    }
  }

  // Como lo ve el cliente: solo lectura, igual que en el PDF.
  if (soloVer) {
    const d = (desc ?? '').trim()
    return <>
      {d && <div className="dbSolic"><small>Usted ha solicitado cotización para:</small><p>{d}</p></div>}
      {beneficios.length > 0 && <div className="dbBen"><h4>Lo que ganás con este trabajo</h4>
        <div className="dbBenGrid">{beneficios.map((b, i) => <div key={i}><i aria-hidden>✓</i><span><b>{b.titulo}</b>{b.descripcion && <small>{b.descripcion}</small>}</span></div>)}</div></div>}
    </>
  }

  return <>
    <div className="oeDesc">
      <label htmlFor={`dbDesc${tabla}${id}`}><b>📝 ¿Qué se va a hacer?</b><small>Lo ve el cliente en el presupuesto: «Usted ha solicitado cotización para…»</small></label>
      <textarea id={`dbDesc${tabla}${id}`} rows={3} value={desc ?? ''} disabled={desc == null} placeholder="Ej.: instalación de red WiFi Mesh para cubrir el salón, el parque y la cocina"
        onChange={(e) => { setDesc(e.target.value); setDescEstado('sin') }} onBlur={() => void guardarDesc()} />
      <div className="oeDescPie">
        <MejorarTextoIA texto={desc ?? ''} tipo="servicio" contexto="Descripción general de la obra para el cliente" onCambiar={(t) => { setDesc(t); void guardarDesc(t) }} />
        <small className={descEstado === 'error' ? 'err' : ''}>{descEstado === 'guardando' ? 'Guardando…' : descEstado === 'ok' ? '✓ Guardado' : descEstado === 'error' ? 'No se pudo guardar' : descEstado === 'sin' ? 'Se guarda al salir del campo' : ''}</small>
      </div>
    </div>
    <div className="oeBen">
      <div className="oeBenCab"><span><b>✅ Lo que ganás con este trabajo</b><small>Beneficios que ve el cliente en el presupuesto</small></span>
        <button type="button" className="mtIABoton" disabled={benEstado === 'pensando' || faltaSql} onClick={() => void redactar()}>{benEstado === 'pensando' ? '✨ Redactando…' : beneficios.length ? '✨ Volver a redactar' : '✨ Redactar con IA'}</button></div>
      {faltaSql && <p className="oeError" role="status">Para guardar los beneficios falta correr en Supabase el SQL «fase {sqlFase}» (beneficios).</p>}
      {benError && <p className="oeError" role="alert">{benError}</p>}
      {beneficios.map((b, i) => <div key={i} className="oeBenFila">
        <textarea className="oeBenTit" rows={1} aria-label={`Beneficio ${i + 1}`} value={b.titulo} placeholder="Ej.: WiFi en todo el salón" onChange={(e) => setBeneficios((l) => l.map((x, j) => (j === i ? { ...x, titulo: e.target.value } : x)))} onBlur={() => void guardarBeneficios()} />
        <textarea aria-label={`Detalle del beneficio ${i + 1}`} rows={Math.max(2, Math.ceil((b.descripcion.length || 1) / 38))} value={b.descripcion} placeholder="Qué gana el cliente con esto" onChange={(e) => setBeneficios((l) => l.map((x, j) => (j === i ? { ...x, descripcion: e.target.value } : x)))} onBlur={() => void guardarBeneficios()} />
        <button type="button" aria-label="Quitar beneficio" onClick={() => { const l = beneficios.filter((_, j) => j !== i); setBeneficios(l); void guardarBeneficios(l) }}>✕</button>
        {/* Lo escribís como te salga y la IA propone versiones mejoradas (título en la 1.ª línea, frase en la 2.ª). */}
        <div className="oeBenIA"><MejorarTextoIA texto={b.titulo || b.descripcion ? `${b.titulo}\n${b.descripcion}`.trim() : ''} tipo="servicio"
          contexto="Beneficio para el cliente en un presupuesto: primera línea un título corto (2 a 5 palabras), segunda línea una frase de lo que gana el cliente"
          onCambiar={(t) => { const [ti, ...resto] = t.split('\n'); const l = beneficios.map((x, j) => (j === i ? { titulo: ti.trim(), descripcion: resto.join(' ').trim() } : x)); setBeneficios(l); void guardarBeneficios(l) }} /></div>
      </div>)}
      <div className="oeDescPie">
        <button type="button" className="oeBenMas" disabled={faltaSql} onClick={() => setBeneficios((l) => [...l, { titulo: '', descripcion: '' }])}>＋ Agregar un beneficio</button>
        <small className={benEstado === 'error' ? 'err' : ''}>{benEstado === 'guardando' ? 'Guardando…' : benEstado === 'ok' ? '✓ Guardado' : benEstado === 'error' ? 'No se pudo guardar' : beneficios.length ? '' : 'Si no hay beneficios, no sale en el PDF'}</small>
      </div>
    </div>
  </>
}
