import { cargarExtrasPendientes, repartirMonto, aplicarCobroAExtras, type ExtraPendiente } from './cobroExtras'
import { nombreArchivo } from './codigoPresupuesto'
import DetalleGanancia from './DetalleGanancia'
import VistaPreviaPdf from './VistaPreviaPdf'
import { generarPdfInformePagos } from './pdfInformePagos'
import { cargarDocumentoObra } from './documentoObra'
import { asegurarLinkPago } from './pagoLink'
import { tomarAccionObra } from './accionObra'
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { supabase } from './supabase'
import { avisoGuardado } from './Animados'
import NuevaObra from './NuevaObra'
import EstadoObraPDF from './EstadoObraPDF'
import InformeObraIA from './InformeObraIA'
import { CompraRapida, MenuRegistrar, type OpcionRegistrar } from './RegistrarObra'
import AdicionalesObra from './AdicionalesObra'
import PersonalObra from './PersonalObra'
import RentabilidadObra from './RentabilidadObra'
import InformeFotos from './InformeFotos'
import AccesosObra from './AccesosObra'
import { LineaAvances, PanelAvance, PresupuestoVivoObra, type AvanceItems } from './ObraEnVivo'
import ResumenObra, { DonaAvance, PresupuestoDocumento, TITULO_SECCION, type TabSeguimiento } from './ResumenObra'
import VistaToggle, { useVista } from './VistaToggle'
import './obrasCard.css'
import { OBRA_ESTADOS, etiquetaObra, claseObra } from './obraEstado'
import { leerFinanzasObra } from './finanzasObra'
import { cargarEstadoPresupuesto, PCT_ANTICIPO, type EstadoPresupuesto } from './estadoObra'
import {
  eliminarObraCompleta,
  mensajeEliminacionObra,
  resumenEliminacionObra,
} from './eliminarObra'
import { confirmarEliminacion } from './confirmar'
import CampoNumero from './CampoNumero'
import CuentaObraResumen from './CuentaObraResumen'
import EditarPresupuestoObra from './EditarPresupuestoObra'
import PanelPresupuestoObra from './PanelPresupuestoObra'
import { avanceEfectivo, correspondePorAvance, cuentasPorObra } from './cuentaObra'
import { estadoTrabajo } from './estadoTrabajo'
import { PillTrabajo, VidaTrabajo } from './VidaTrabajo'
import { cargarFormasPago, cobradoPorMedio, textoMedios, type FormasPago } from './formasPago'

type EstadoObra = 'en_proceso' | 'finalizada' | 'observacion'

type Obra = {
  id: number
  cliente_id: number
  nombre_obra: string
  direccion: string | null
  localidad: string | null
  estado: EstadoObra | null
  fecha_inicio: string | null
  fecha_fin_estimada: string | null
  descripcion: string | null
  porcentaje_avance: number
  activo: boolean
}

type Cliente = {
  id: number
  nombre: string
  apellido: string | null
  direccion: string | null
  localidad: string | null
}

type AvanceObra = {
  id: number
  created_at: string
  obra_id: number
  fecha: string
  titulo: string
  descripcion: string | null
  estado: EstadoObra
  porcentaje: number
}

type ImagenObra = {
  id: number
  storage_path: string
  tipo: string
  descripcion: string | null
  created_at: string
  avance_id: number | null
  url?: string
}

type FiltroEstado = 'todos' | EstadoObra

// pendiente = saldo de la obra + gastos extra que el cliente todavía no devolvió.
type ResumenEco = { valor: number; cobrado: number; pendiente: number; obra: number; extras: number }

// Datos para los avisos de las tarjetas del tablero.
type AvisosObra = { adicPendientes: number; personal: number; accesos: number }

const avanceInicial = {
  fecha: new Date().toISOString().slice(0, 10),
  titulo: '',
  descripcion: '',
  estado: 'en_proceso' as EstadoObra,
  porcentaje: 0,
}

// onVerPresupuesto se sigue aceptando por compatibilidad, pero la ficha de la obra
// ya no lo usa: todo se ve en un único documento (presupuesto y estado de obra).
// Dentro de "Trabajos": grupo = qué obras mostrar (en curso o terminadas) y sin encabezado propio.
export type GrupoObras = 'en_obra' | 'terminadas'
// Una obra al 100% se muestra Finalizada aunque haya quedado guardada "En proceso".
const estadoMostrado = (o: { estado: string | null; porcentaje_avance?: number | string | null }) => (Number(o.porcentaje_avance) >= 100 && (o.estado ?? 'en_proceso') === 'en_proceso' ? 'finalizada' : o.estado) as EstadoObra | null
const obraTerminada = (o: { estado: string | null; porcentaje_avance?: number | string | null }) => o.estado === 'finalizada' || o.estado === 'observacion' || Number(o.porcentaje_avance) >= 100

function Obras({ obraAbrirId, onObraAbierta, onVerPresupuesto, conIA = false, grupo, embebido = false, busquedaExterna, onNuevoPresupuesto, soloVentanas = false, onCambio, revision = 0 }: { revision?: number; soloVentanas?: boolean; onCambio?: () => void; onNuevoPresupuesto?: (obra: { id: number; cliente_id: number }) => void; busquedaExterna?: string; obraAbrirId?: number | null; onObraAbierta?: () => void; onVerPresupuesto?: (presupuestoId: number) => void; conIA?: boolean; grupo?: GrupoObras; embebido?: boolean } = {}) {
  const puedeInformeIA = conIA
  const [obras, setObras] = useState<Obra[]>([])
  const [presupuestosObra, setPresupuestosObra] = useState<{ id: number; obra_id: number | null; total: number | string; estado: string; activo: boolean; titulo: string }[]>([])
  const [informeObra, setInformeObra] = useState<Obra | null>(null)
  // Informe de pagos (PDF solo con los pagos, mismo formato que el presupuesto).
  const [informePagos, setInformePagos] = useState<Obra | null>(null)
  // Detalle de "Vas a ganar" (lo que suma y lo que resta).
  const [verGanancia, setVerGanancia] = useState(false)
  // Editor del presupuesto abierto desde la obra; docVersion rearma el documento al guardar.
  const [editarPresupuestoId, setEditarPresupuestoId] = useState<number | null>(null)
  const [docVersion, setDocVersion] = useState(0)
  const [informeIA, setInformeIA] = useState<Obra | null>(null)
  const [seguTab, setSeguTab] = useState<TabSeguimiento>('resumen')
  // Ganancia de la obra (la calcula el cuadro "Vas a ganar") para el encabezado.
  const [gananciaObra, setGananciaObra] = useState<number | null>(null)
  // Al entrar o salir de una sección, la ficha vuelve arriba.
  useEffect(() => { document.querySelector('.obraSeguimientoModal')?.scrollTo({ top: 0 }) }, [seguTab])
  // "➕ Registrar": menú único para cargar cosas en la obra.
  const [menuRegistrar, setMenuRegistrar] = useState(false)
  const [compraRapida, setCompraRapida] = useState(false)
  const [abrirCobro, setAbrirCobro] = useState(0)
  const [abrirPersonal, setAbrirPersonal] = useState<{ form: 'pago' | 'jornal'; n: number } | null>(null)
  const [abrirAdic, setAbrirAdic] = useState<{ tipo: string; n: number } | null>(null)
  const [refrescoResumen, setRefrescoResumen] = useState(0)
  const [menuFicha, setMenuFicha] = useState(false)
  const [hojaEnviar, setHojaEnviar] = useState(false)
  const [clientes, setClientes] = useState<Cliente[]>([])
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [busqueda, setBusqueda] = useState('')
  // Lo que corresponde cobrar hoy de cada obra (según el avance) y si el resumen está abierto.
  const [cuentas, setCuentas] = useState<ReturnType<typeof cuentasPorObra>>({})
  const [verNumeros, setVerNumeros] = useState(false)
  const [filtroEstado, setFiltroEstado] =
    useState<FiltroEstado>('todos')
  const [mostrarFormulario, setMostrarFormulario] =
    useState(false)
  const [obraEditando, setObraEditando] =
    useState<Obra | null>(null)
  const [actualizacion, setActualizacion] = useState(0)

  const [obraSeguimiento, setObraSeguimiento] =
    useState<Obra | null>(null)
  const [avances, setAvances] = useState<AvanceObra[]>([])
  const [cargandoAvances, setCargandoAvances] =
    useState(false)
  const [errorAvances, setErrorAvances] = useState('')
  const [mostrarNuevoAvance, setMostrarNuevoAvance] =
    useState(false)
  const [guardandoAvance, setGuardandoAvance] =
    useState(false)
  const [formularioAvance, setFormularioAvance] =
    useState(avanceInicial)
  const [editandoAvanceId, setEditandoAvanceId] = useState<number | null>(null)
  const [imagenes, setImagenes] = useState<ImagenObra[]>([])
  const [fotoAvance, setFotoAvance] = useState<File | null>(null)
  const [economia, setEconomia] = useState<Record<number, ResumenEco>>({})
  const [avisosBase, setAvisosBase] = useState<{ datos: Record<number, AvisosObra>; hayAccesos: boolean }>({ datos: {}, hayAccesos: false })
  // Si los presupuestos no se pudieron cargar, se muestran todas las obras
  // (mejor ver de más que esconder obras por un error de conexión).
  const [presupuestosOk, setPresupuestosOk] = useState(true)
  const [eliminandoObra, setEliminandoObra] = useState<number | null>(null)
  const [vista, setVista] = useVista('obras', 'kanban')
  // En el celular las columnas no entran: se muestra una lista hacia abajo.
  const [esMovil, setEsMovil] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 700px)').matches)
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 700px)')
    if (!mq) return
    const cambio = () => setEsMovil(mq.matches)
    mq.addEventListener?.('change', cambio)
    return () => mq.removeEventListener?.('change', cambio)
  }, [])
  // Estado de cuenta de la obra abierta: el MISMO cálculo que el documento.
  const [cuenta, setCuenta] = useState<EstadoPresupuesto | null>(null)
  const [cargandoCuenta, setCargandoCuenta] = useState(false)
  const [errorCuenta, setErrorCuenta] = useState('')

  useEffect(() => {
    async function cargarDatos() {
      setCargando(true)
      setError('')

      const [resultadoObras, resultadoClientes, rPresupuestos, rAdicionales, rPagos, rAsignaciones, rAccesos] =
        await Promise.all([
          supabase
            .from('obras')
            .select(`
              id,
              cliente_id,
              nombre_obra,
              direccion,
              localidad,
              estado,
              fecha_inicio,
              fecha_fin_estimada,
              descripcion,
              porcentaje_avance,
              activo
            `)
            .order('created_at', { ascending: false }),

          supabase
            .from('Clientes')
            .select(
              'id, nombre, apellido, direccion, localidad',
            )
            .order('nombre', { ascending: true }),

          supabase.from('presupuestos').select('id, obra_id, total, estado, activo, titulo'),
          supabase.from('adicionales').select('obra_id, importe, estado, tipo'),
          supabase.from('pagos').select('monto, obra_id, presupuesto_id'),
          supabase.from('obra_asignaciones').select('obra_id'),
          supabase.from('obra_accesos').select('obra_id'),
        ])

      if (resultadoObras.error || resultadoClientes.error) {
        console.error(
          resultadoObras.error || resultadoClientes.error,
        )
        setError('No se pudieron cargar las obras.')
      } else {
        setObras((resultadoObras.data ?? []) as Obra[])
        setClientes(resultadoClientes.data ?? [])
        if (rPresupuestos.error) console.error('No se pudieron cargar los presupuestos de las obras:', rPresupuestos.error)
        setPresupuestosObra(rPresupuestos.error ? [] : (rPresupuestos.data ?? []) as typeof presupuestosObra)
        setPresupuestosOk(!rPresupuestos.error)
        setCuentas(cuentasPorObra(
          (resultadoObras.data ?? []) as Obra[],
          rPresupuestos.error ? [] : rPresupuestos.data ?? [],
          rAdicionales.error ? [] : rAdicionales.data ?? [],
          rPagos.error ? [] : rPagos.data ?? [],
        ))
        setEconomia(calcularEconomia(
          rPresupuestos.error ? [] : rPresupuestos.data ?? [],
          rAdicionales.error ? [] : rAdicionales.data ?? [],
          rPagos.error ? [] : rPagos.data ?? [],
        ))
        const datos: Record<number, AvisosObra> = {}
        const aviso = (id: number) => (datos[id] ??= { adicPendientes: 0, personal: 0, accesos: 0 })
        for (const a of rAdicionales.data ?? []) if (a.obra_id != null && a.estado === 'pendiente') aviso(a.obra_id).adicPendientes++
        for (const a of rAsignaciones.data ?? []) if (a.obra_id != null) aviso(a.obra_id).personal++
        for (const a of rAccesos.data ?? []) if (a.obra_id != null) aviso(a.obra_id).accesos++
        // Sin la tabla de accesos (SQL sin correr) no se avisa "sin accesos".
        setAvisosBase({ datos, hayAccesos: !rAccesos.error })
      }

      setCargando(false)
    }

    cargarDatos()
  }, [actualizacion, revision])

  // Presupuesto aceptado de la obra abierta (el documento vivo).
  const presupuestoAceptado = obraSeguimiento
    ? presupuestosObra.find((p) => Number(p.obra_id) === Number(obraSeguimiento.id) && p.activo !== false && p.estado === 'aceptado') ?? null
    : null

  // Estado de cuenta de la obra abierta: se recarga al guardar o cambiar de pestaña.
  useEffect(() => {
    let vigente = true
    setCuenta(null)
    setErrorCuenta('')
    if (!presupuestoAceptado) return
    setCargandoCuenta(true)
    cargarEstadoPresupuesto(presupuestoAceptado.id, Number(presupuestoAceptado.total) || 0)
      .then((e) => { if (vigente) setCuenta(e) })
      .catch((fallo) => { console.error(fallo); if (vigente) setErrorCuenta('No se pudo cargar el estado de cuenta.') })
      .finally(() => { if (vigente) setCargandoCuenta(false) })
    return () => { vigente = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presupuestoAceptado?.id, presupuestoAceptado?.total, seguTab, actualizacion])

  // Abrir automáticamente una obra cuando se llega desde otro módulo (ej. Finanzas)
  const recargadaPara = useRef<number | null>(null)
  useEffect(() => {
    if (obraAbrirId == null) { recargadaPara.current = null; return }
    if (obras.length === 0) return
    const obra = obras.find((o) => o.id === obraAbrirId)
    if (obra) {
      abrirSeguimiento(obra); onObraAbierta?.()
      // Se recargan los datos una vez: el presupuesto pudo cambiar en otra pantalla (por ejemplo, recién aceptado).
      if (recargadaPara.current !== obraAbrirId) { recargadaPara.current = obraAbrirId; setActualizacion((v) => v + 1) }
      // Si se pidió algo puntual (ej. cobrar), se abre directo ese formulario.
      const op = tomarAccionObra(obra.id)
      if (op) elegirRegistro(op)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [obraAbrirId, obras])

  function obtenerCliente(clienteId: number) {
    const cliente = clientes.find(
      (item) => item.id === clienteId,
    )

    if (!cliente) return 'Cliente no disponible'

    return `${cliente.nombre} ${
      cliente.apellido ?? ''
    }`.trim()
  }

  function formatearFecha(fecha: string | null) {
    if (!fecha) return 'Sin fecha'

    return new Date(`${fecha.slice(0, 10)}T00:00:00`)
      .toLocaleDateString('es-AR')
  }

  const etiquetaEstado = etiquetaObra
  const claseEstado = claseObra

  function cerrarFormulario() {
    setMostrarFormulario(false)
    setObraEditando(null)
  }

  function obraGuardada() {
    cerrarFormulario()
    setActualizacion((valor) => valor + 1)
  }

  // Si la obra abierta se editó, se actualiza con los datos nuevos al recargar.
  useEffect(() => {
    if (!obraSeguimiento) return
    const actualizada = obras.find((o) => o.id === obraSeguimiento.id)
    if (actualizada && (actualizada.nombre_obra !== obraSeguimiento.nombre_obra || actualizada.cliente_id !== obraSeguimiento.cliente_id)) {
      setObraSeguimiento({ ...obraSeguimiento, nombre_obra: actualizada.nombre_obra, cliente_id: actualizada.cliente_id, direccion: actualizada.direccion, localidad: actualizada.localidad })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [obras])

  async function cargarAvances(obraId: number) {
    setCargandoAvances(true)
    setErrorAvances('')

    const { data, error: errorCarga } = await supabase
      .from('obra_avances')
      .select(`
        id,
        created_at,
        obra_id,
        fecha,
        titulo,
        descripcion,
        estado,
        porcentaje
      `)
      .eq('obra_id', obraId)
      .order('fecha', { ascending: false })
      .order('created_at', { ascending: false })

    if (errorCarga) {
      console.error(errorCarga)
      setErrorAvances('No se pudo cargar el seguimiento.')
    } else {
      setAvances((data ?? []) as AvanceObra[])
    }

    setCargandoAvances(false)
  }

  async function cargarImagenes(obraId: number) {
    const { data, error: errorCarga } = await supabase
      .from('obra_imagenes')
      .select('id, storage_path, tipo, descripcion, created_at, avance_id')
      .eq('obra_id', obraId)
      .order('created_at', { ascending: false })

    if (errorCarga) {
      console.error(errorCarga)
      setErrorAvances('No se pudieron cargar las fotografías.')
      return
    }

    const conUrls = await Promise.all(
      ((data ?? []) as ImagenObra[]).map(async (imagen) => {
        const { data: url } = await supabase.storage
          .from('obras')
          .createSignedUrl(imagen.storage_path, 3600)
        return { ...imagen, url: url?.signedUrl }
      }),
    )
    setImagenes(conUrls)
  }

  // Avance por ítems del presupuesto de la obra abierta (undefined = cargando).
  const [avanceItems, setAvanceItems] = useState<AvanceItems | null | undefined>(undefined)
  useEffect(() => { setAvanceItems(undefined) }, [obraSeguimiento?.id])
  // Si algún ítem tiene avance, la obra se lleva por ítems: su % sale solo de ahí.
  const usaItems = useRef(false)
  usaItems.current = !!avanceItems && avanceItems.tramos.some((x) => x.av > 0)
  function abrirNuevoAvance(porcentaje?: number) {
    setFotoAvance(null)
    setEditandoAvanceId(null)
    setFormularioAvance({
      ...avanceInicial,
      fecha: new Date().toISOString().slice(0, 10),
      estado: (obraSeguimiento?.estado as EstadoObra) ?? 'en_proceso',
      porcentaje: porcentaje ?? Number(obraSeguimiento?.porcentaje_avance || 0),
      ...(porcentaje != null && porcentaje >= 100 ? { estado: 'finalizada' as EstadoObra, titulo: 'Obra terminada' } : {}),
    })
    setMostrarNuevoAvance(true)
  }

  // "💵 Cobrar" de la lista: abre la obra directo en el formulario de cobro.
  function cobrarObra(obra: Obra) {
    abrirSeguimiento(obra)
    elegirRegistro('cobro')
  }

  function elegirRegistro(o: OpcionRegistrar) {
    setMenuRegistrar(false)
    const n = Date.now()
    const irA = (tab: TabSeguimiento) => setSeguTab(tab)
    switch (o) {
      case 'cobro': irA('finanzas'); setAbrirCobro(n); break
      case 'pago_empleado': irA('personal'); setAbrirPersonal({ form: 'pago', n }); break
      case 'jornal': irA('personal'); setAbrirPersonal({ form: 'jornal', n }); break
      case 'compra': setCompraRapida(true); break
      case 'gasto_reintegro': irA('adicionales'); setAbrirAdic({ tipo: 'gasto_extra', n }); break
      case 'extra': irA('adicionales'); setAbrirAdic({ tipo: 'producto', n }); break
      case 'descuento': irA('adicionales'); setAbrirAdic({ tipo: 'bonificacion', n }); break
      case 'avance':
        // En la obra en vivo se carga en la hoja de abajo, sin salir.
        if (seguTab === 'resumen') { abrirNuevoAvance(); break }
        irA('timeline'); abrirNuevoAvance()
        setTimeout(() => document.querySelector('[data-registrar]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150)
        break
    }
  }

  function abrirSeguimiento(obra: Obra) {
    setObraSeguimiento(obra)
    setSeguTab('resumen')
    setMenuFicha(false)
    setMostrarNuevoAvance(false)
    setFotoAvance(null)
    setFormularioAvance({
      ...avanceInicial,
      fecha: new Date().toISOString().slice(0, 10),
      estado: obra.estado ?? 'en_proceso',
      porcentaje: Number(obra.porcentaje_avance || 0),
    })
    cargarAvances(obra.id)
    cargarImagenes(obra.id)
  }

  function cerrarSeguimiento() {
    onCambio?.()
    setGananciaObra(null)
    setHojaEnviar(false)
    setObraSeguimiento(null)
    setAvances([])
    setImagenes([])
    setMostrarNuevoAvance(false)
    setFotoAvance(null)
    setErrorAvances('')
  }

  // Elimina la obra con todo lo cargado en ella (avances, fotos, compras,
  // costos, adicionales, personal y cobros), previa confirmación.
  async function eliminarObra(obra: Obra) {
    if (eliminandoObra !== null) return

    setEliminandoObra(obra.id)

    try {
      const resumen = await resumenEliminacionObra(obra.id)

      if (!confirmarEliminacion(mensajeEliminacionObra(obra.nombre_obra, resumen), { escribir: true })) {
        return
      }

      const resultado = await eliminarObraCompleta(obra.id)

      if (!resultado.ok) {
        window.alert(resultado.mensaje)
        return
      }

      if (obraSeguimiento?.id === obra.id) cerrarSeguimiento()
      setActualizacion((valor) => valor + 1)

      if (resultado.presupuestosAceptados > 0) {
        window.alert(
          'La obra se eliminó. El presupuesto vinculado sigue en estado Aceptado: ' +
            'si el trabajo se canceló, pasalo a Rechazado desde Presupuestos.',
        )
      }
    } catch (fallo) {
      console.error(fallo)
      window.alert('No se pudo revisar la obra. No se borró nada.')
    } finally {
      setEliminandoObra(null)
    }
  }

  function actualizarAvance(
    campo: keyof typeof formularioAvance,
    valor: string | number,
  ) {
    setFormularioAvance((anterior) => ({
      ...anterior,
      [campo]: valor,
      // Al llegar al 100% la obra pasa sola a Finalizada.
      ...(campo === 'porcentaje' && Number(valor) >= 100 && anterior.estado === 'en_proceso' ? { estado: 'finalizada' as EstadoObra } : {}),
    }))
  }

  // El porcentaje define el estado: 100% = Finalizada; menos = En proceso.
  function fijarPorcentaje(n: number) {
    const pct = Math.min(100, Math.max(0, n || 0))
    setFormularioAvance((anterior) => ({
      ...anterior,
      porcentaje: pct,
      estado: pct >= 100 ? (anterior.estado === 'observacion' ? 'observacion' : 'finalizada') : 'en_proceso',
    }))
  }

  function cambiarEstadoAvance(estado: EstadoObra) {
    setFormularioAvance((anterior) => ({
      ...anterior,
      estado,
      porcentaje:
        estado === 'finalizada' || estado === 'observacion' ? 100 : anterior.porcentaje,
    }))
  }

  async function guardarAvance(
    evento: FormEvent<HTMLFormElement>,
  ) {
    evento.preventDefault()

    if (!obraSeguimiento) return

    if (!formularioAvance.titulo.trim()) {
      setErrorAvances('Ingresá un título para el avance.')
      return
    }

    setGuardandoAvance(true)
    setErrorAvances('')

    const datosAvance = {
      obra_id: obraSeguimiento.id,
      fecha: formularioAvance.fecha,
      titulo: formularioAvance.titulo.trim(),
      descripcion: formularioAvance.descripcion.trim() || null,
      // 100% = terminada; y una obra terminada siempre queda en 100%.
      estado: Number(formularioAvance.porcentaje) >= 100 ? (formularioAvance.estado === 'observacion' ? 'observacion' : 'finalizada') : 'en_proceso',
      porcentaje: Math.min(100, Math.max(0, Number(formularioAvance.porcentaje) || 0)),
    }

    let avanceId = editandoAvanceId

    if (editandoAvanceId) {
      const { error: errorGuardar } = await supabase
        .from('obra_avances')
        .update(datosAvance)
        .eq('id', editandoAvanceId)

      if (errorGuardar) {
        console.error(errorGuardar)
        setErrorAvances('No se pudo guardar el avance.')
        setGuardandoAvance(false)
        return
      }
    } else {
      const { data: creado, error: errorGuardar } = await supabase
        .from('obra_avances')
        .insert(datosAvance)
        .select('id')
        .single()

      if (errorGuardar) {
        console.error(errorGuardar)
        setErrorAvances('No se pudo guardar el avance.')
        setGuardandoAvance(false)
        return
      }
      avanceId = creado?.id ?? null
    }

    // La foto es opcional: si el avance se guardó pero la foto falla, avisamos
    // pero no perdemos el avance ya guardado.
    if (fotoAvance && avanceId) {
      const nombreSeguro = fotoAvance.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      const ruta = `${obraSeguimiento.id}/${Date.now()}-${nombreSeguro}`
      const subida = await supabase.storage.from('obras').upload(ruta, fotoAvance)

      if (subida.error) {
        console.error(subida.error)
        setErrorAvances('El avance se guardó, pero no se pudo subir la foto.')
      } else {
        const registro = await supabase.from('obra_imagenes').insert({
          obra_id: obraSeguimiento.id,
          avance_id: avanceId,
          storage_path: ruta,
          tipo: 'avance',
          descripcion: null,
        })
        if (registro.error) console.error(registro.error)
      }
    }

    await sincronizarObra(obraSeguimiento)
    setMostrarNuevoAvance(false)
    setEditandoAvanceId(null)
    avisoGuardado(editandoAvanceId ? 'Avance actualizado' : 'Avance guardado')
    setFotoAvance(null)
    setFormularioAvance({
      ...avanceInicial,
      fecha: new Date().toISOString().slice(0, 10),
      estado: formularioAvance.estado,
      porcentaje: Number(formularioAvance.porcentaje),
    })
    setGuardandoAvance(false)
    setActualizacion((valor) => valor + 1)
    cargarAvances(obraSeguimiento.id)
    cargarImagenes(obraSeguimiento.id)
  }

  // Avance por ítems: al marcar un ítem, la obra toma el % que sale de los ítems
  // (con decimales, para que el cobro dé exacto). No se crean puntos de avance.
  // Se encolan para que, si se tocan varios ítems seguidos, quede el último.
  const colaAvance = useRef<Promise<void>>(Promise.resolve())
  function guardarAvanceItems(a: AvanceItems) {
    const obra = obraSeguimiento
    if (!obra) return
    colaAvance.current = colaAvance.current.then(async () => {
      const pct = Math.min(100, Math.max(0, Math.round(a.porcentaje * 1e6) / 1e6))
      const estado = (pct >= 100 ? (obra.estado === 'observacion' ? 'observacion' : 'finalizada') : 'en_proceso') as EstadoObra
      let r = await supabase.from('obras').update({ porcentaje_avance: pct, estado }).eq('id', obra.id)
      // Sin el SQL de la fase 41 la columna no acepta decimales: se guarda redondeado.
      if (r.error) r = await supabase.from('obras').update({ porcentaje_avance: Math.round(pct), estado }).eq('id', obra.id)
      if (r.error) { console.error(r.error); setErrorAvances('No se pudo actualizar el avance de la obra.'); return }
      setObraSeguimiento((o) => (o && o.id === obra.id ? { ...o, porcentaje_avance: pct, estado } : o))
      setObras((lista) => lista.map((o) => (o.id === obra.id ? { ...o, porcentaje_avance: pct, estado } : o)))
      setActualizacion((v) => v + 1)
    }).catch((e) => console.error(e))
  }

  // Obra sin presupuesto aceptado: el presupuesto que tiene en curso (borrador o
  // enviado) y el aviso que explica por qué no hay cobros ni ítems.
  const presEnCurso = obraSeguimiento
    ? presupuestosObra.find((p) => Number(p.obra_id) === Number(obraSeguimiento.id) && p.activo !== false && (p.estado === 'borrador' || p.estado === 'enviado')) ?? null
    : null
  function avisoSinAceptar(): { texto: string; abrir: () => void } | null {
    const obra = obraSeguimiento
    if (!obra || presupuestoAceptado) return null
    if (presEnCurso && onVerPresupuesto) {
      const id = presEnCurso.id
      return { texto: `El presupuesto de esta obra está ${presEnCurso.estado === 'borrador' ? 'en armado (borrador)' : 'enviado'}, todavía no aceptado: por eso no ves cobros ni ítems. Tocá para abrirlo y marcar «✅ Aceptó».`, abrir: () => { cerrarSeguimiento(); onVerPresupuesto(id) } }
    }
    if (onNuevoPresupuesto) return { texto: 'La obra todavía no tiene presupuesto. Tocá para armarlo.', abrir: () => { cerrarSeguimiento(); onNuevoPresupuesto({ id: obra.id, cliente_id: obra.cliente_id }) } }
    return null
  }

  // ---------- Cambiar la etapa tocando Armando / Enviado / En obra / Terminado ----------
  // (con confirmación). Atrás de "En obra" el presupuesto vuelve a enviado o borrador.
  const [etapaPedida, setEtapaPedida] = useState<number | null>(null)
  const [cambiandoEtapa, setCambiandoEtapa] = useState(false)
  const [errorEtapa, setErrorEtapa] = useState('')
  const [vueltaItems, setVueltaItems] = useState(0)
  async function cambiarEtapa(destino: number) {
    const obra = obraSeguimiento
    if (!obra) return
    setCambiandoEtapa(true); setErrorEtapa('')
    try {
      if (destino <= 1) {
        // Vuelve a Enviado o Armando: el presupuesto deja de estar aceptado.
        if (!presupuestoAceptado) throw new Error('Esta obra no tiene un presupuesto aceptado.')
        const { error: e } = await supabase.from('presupuestos').update({ estado: destino === 1 ? 'enviado' : 'borrador' }).eq('id', presupuestoAceptado.id)
        if (e) throw e
        const id = presupuestoAceptado.id
        setEtapaPedida(null)
        avisoGuardado(destino === 1 ? 'El presupuesto volvió a Enviado' : 'El presupuesto volvió a Armando')
        cerrarSeguimiento()
        onVerPresupuesto?.(id)
        return
      }
      if (destino === 3) {
        // Terminado: con avance por ítems, todos los ítems quedan al 100%.
        if (usaItems.current && presupuestoAceptado) {
          const { error: e } = await supabase.from('presupuesto_items').update({ avance: 100 }).eq('presupuesto_id', presupuestoAceptado.id)
          if (e) throw e
        }
        const { error: e } = await supabase.from('obras').update({ estado: 'finalizada', porcentaje_avance: 100 }).eq('id', obra.id)
        if (e) throw e
        setObraSeguimiento((o) => (o && o.id === obra.id ? { ...o, estado: 'finalizada', porcentaje_avance: 100 } : o))
        setObras((lista) => lista.map((o) => (o.id === obra.id ? { ...o, estado: 'finalizada', porcentaje_avance: 100 } : o)))
        avisoGuardado('Obra marcada como terminada')
      } else {
        // En obra (desde Terminado): con avance por ítems, el % sale de los ítems.
        const pctItems = usaItems.current && avanceItems ? avanceItems.porcentaje : null
        if (pctItems != null && pctItems >= 99.995) throw new Error('Todos los ítems están al 100%: para volver a "En obra", bajá el avance de algún ítem en el presupuesto (Avance de este ítem).')
        const actual = Number(obra.porcentaje_avance) || 0
        const pct = pctItems ?? (actual >= 100 ? 99 : actual)
        const { error: e } = await supabase.from('obras').update({ estado: 'en_proceso', porcentaje_avance: pct }).eq('id', obra.id)
        if (e) throw e
        setObraSeguimiento((o) => (o && o.id === obra.id ? { ...o, estado: 'en_proceso', porcentaje_avance: pct } : o))
        setObras((lista) => lista.map((o) => (o.id === obra.id ? { ...o, estado: 'en_proceso', porcentaje_avance: pct } : o)))
        avisoGuardado('La obra volvió a En obra')
      }
      setEtapaPedida(null)
      setVueltaItems((v) => v + 1)
      setActualizacion((v) => v + 1)
      onCambio?.()
    } catch (e) {
      console.error(e)
      setErrorEtapa((e as Error).message?.startsWith('Todos') || (e as Error).message?.startsWith('Esta obra') ? (e as Error).message : 'No se pudo cambiar el estado. Probá de nuevo.')
    } finally { setCambiandoEtapa(false) }
  }

  // Al abrir la obra: si los ítems dicen otro % que el guardado (por ejemplo, de
  // antes de este cambio), la obra se pone al día sola.
  useEffect(() => {
    if (!avanceItems || !usaItems.current || !obraSeguimiento) return
    if (Math.abs(avanceItems.porcentaje - (Number(obraSeguimiento.porcentaje_avance) || 0)) > 0.009) guardarAvanceItems(avanceItems)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avanceItems])

  // El estado y % de la obra siempre reflejan el avance MÁS RECIENTE (al crear,
  // editar o eliminar). Sin avances, la obra vuelve a 0% en proceso.
  async function sincronizarObra(obra: NonNullable<typeof obraSeguimiento>) {
    // Obra llevada por ítems: el % no sale de los puntos de avance (son fotos y notas).
    if (usaItems.current) return
    const { data: ultimo } = await supabase
      .from('obra_avances')
      .select('estado,porcentaje')
      .eq('obra_id', obra.id)
      .order('fecha', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle()
    const estado = (ultimo?.estado ?? 'en_proceso') as EstadoObra
    const porcentaje = ultimo ? Number(ultimo.porcentaje) : 0
    await supabase.from('obras').update({ estado, porcentaje_avance: porcentaje }).eq('id', obra.id)
    setObraSeguimiento({ ...obra, estado, porcentaje_avance: porcentaje })
  }

  async function eliminarAvance(avance: AvanceObra) {
    if (!obraSeguimiento) return
    if (!window.confirm(`¿Eliminar el avance "${avance.titulo}" (${avance.porcentaje}%)? Si tiene fotos, también se borran. No se puede deshacer.`)) return
    const { data: fotos } = await supabase.from('obra_imagenes').select('id,storage_path').eq('avance_id', avance.id)
    const rutas = ((fotos ?? []) as { storage_path: string | null }[]).map((f) => f.storage_path).filter((x): x is string => !!x)
    if (rutas.length) await supabase.storage.from('obras').remove(rutas)
    if (fotos?.length) await supabase.from('obra_imagenes').delete().eq('avance_id', avance.id)
    const { error: fallo } = await supabase.from('obra_avances').delete().eq('id', avance.id)
    if (fallo) { console.error(fallo); window.alert('No se pudo eliminar el avance.'); return }
    if (editandoAvanceId === avance.id) { setEditandoAvanceId(null); setMostrarNuevoAvance(false) }
    await sincronizarObra(obraSeguimiento)
    avisoGuardado('Avance eliminado')
    setActualizacion((valor) => valor + 1)
    cargarAvances(obraSeguimiento.id)
    cargarImagenes(obraSeguimiento.id)
  }

  function editarAvance(avance: AvanceObra) {
    setEditandoAvanceId(avance.id)
    setFotoAvance(null)
    setFormularioAvance({
      fecha: (avance.fecha || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
      titulo: avance.titulo,
      descripcion: avance.descripcion ?? '',
      estado: avance.estado,
      porcentaje: Number(avance.porcentaje) || 0,
    })
    setMostrarNuevoAvance(true)
  }

  // Una obra aparece en esta pantalla recién cuando tiene al menos un
  // presupuesto ACEPTADO (y activo). Las obras cargadas desde Clientes que
  // todavía no tienen presupuesto aceptado quedan solo en la ficha del cliente.
  const obrasConPresupuestoAceptado = new Set(
    presupuestosObra
      .filter((p) => p.obra_id != null && p.activo !== false && p.estado === 'aceptado')
      .map((p) => Number(p.obra_id)),
  )
  const obrasVisibles = presupuestosOk
    ? obras.filter((obra) => obrasConPresupuestoAceptado.has(Number(obra.id)))
    : obras
  const obrasEsperandoPresupuesto = obras.length - obrasVisibles.length

  const obrasFiltradas = obrasVisibles.filter((obra) => {
    const texto = `
      ${obra.nombre_obra}
      ${obra.direccion ?? ''}
      ${obra.localidad ?? ''}
      ${obra.estado ?? ''}
      ${obtenerCliente(obra.cliente_id)}
    `.toLowerCase()

    const coincideBusqueda = texto.includes(
      (busquedaExterna ?? busqueda).toLowerCase().trim(),
    )

    const coincideEstado =
      filtroEstado === 'todos' ||
      obra.estado === filtroEstado
    const coincideGrupo = !grupo || (grupo === 'terminadas' ? obraTerminada(obra) : !obraTerminada(obra))

    return coincideBusqueda && coincideEstado && coincideGrupo
  })

  // Avisos cortos de cada tarjeta: lo que necesita atención sin abrir la obra.
  function avisosDe(obra: Obra): string[] {
    const a = avisosBase.datos[obra.id] ?? { adicPendientes: 0, personal: 0, accesos: 0 }
    const avance = Number(obra.porcentaje_avance || 0)
    const terminada = obra.estado === 'finalizada' || obra.estado === 'observacion' || avance >= 100
    const lista: string[] = []
    if (a.adicPendientes > 0) lista.push(`${a.adicPendientes} por aprobar`)
    if (!terminada && a.personal === 0) lista.push('Sin personal')
    if (avisosBase.hayAccesos && a.accesos === 0 && (terminada || avance >= 80)) lista.push('Sin accesos')
    return lista
  }

  // Formulario de avance: en la pestaña de avances y en la hoja de la obra en vivo.
  const formAvance = (
              <form
                className="avanceForm clienteForm"
                data-registrar={seguTab === 'timeline' ? '' : undefined}
                onSubmit={guardarAvance}
              >
                <div className="formGrid">
                  <label>
                    Fecha
                    <input
                      type="date"
                      value={formularioAvance.fecha}
                      onChange={(evento) =>
                        actualizarAvance(
                          'fecha',
                          evento.target.value,
                        )
                      }
                      required
                    />
                  </label>



                  <label className="formFull">
                    Título del avance *
                    <input
                      value={formularioAvance.titulo}
                      onChange={(evento) =>
                        actualizarAvance(
                          'titulo',
                          evento.target.value,
                        )
                      }
                      placeholder="Ej.: Canalización terminada"
                      required
                    />
                  </label>

                  {/* Con presupuesto aceptado el avance se marca por ítem: acá van solo fotos y notas. */}
                  {presupuestoAceptado ? <p className="formFull gestionAyuda">El avance de esta obra se marca por ítem, en el presupuesto (pestaña Obra). Acá cargás fotos y notas de lo que se hizo.</p> : <>
                  {/* Avance y estado son lo mismo: 100% = obra terminada */}
                  <div className="formFull avancePct">
                    <span className="avancePctTit">Avance de la obra</span>
                    <div className="avancePctFila">
                      <CampoNumero min="0" max="100" value={formularioAvance.porcentaje} onChange={(evento) => fijarPorcentaje(Number(evento.target.value))} required />
                      <span>%</span>
                      <div className="caChips">
                        {[25, 50, 75, 100].map((n) => <button type="button" key={n} className={Number(formularioAvance.porcentaje) === n ? 'activo' : ''} onClick={() => fijarPorcentaje(n)}>{n === 100 ? '100% · Terminada' : `${n}%`}</button>)}
                      </div>
                    </div>
                    <input type="range" className="oeRango" min={0} max={100} step={5} value={Number(formularioAvance.porcentaje) || 0} onChange={(e) => fijarPorcentaje(Number(e.target.value))} aria-label="Avance de la obra" />
                    <small className="avancePctEstado">{Number(formularioAvance.porcentaje) >= 100 ? '🏁 La obra queda Finalizada' : '🏗️ La obra sigue En proceso'}</small>
                    {Number(formularioAvance.porcentaje) >= 100 && (
                      <label className="caCheck"><input type="checkbox" checked={formularioAvance.estado === 'observacion'} onChange={(e) => cambiarEstadoAvance(e.target.checked ? 'observacion' : 'finalizada')} /> Terminada con observaciones (queda algo para revisar)</label>
                    )}
                    {cuenta && (() => {
                      const pct = Math.min(100, Math.max(0, Number(formularioAvance.porcentaje) || 0))
                      const correspondeObra = correspondePorAvance(cuenta.anticipo, cuenta.totalActualizado, pct)
                      const falta = Math.max(0, correspondeObra - cuenta.cobrado)
                      return (
                        <div className="avanceCobro">
                          <b>💵 Con este avance, el cliente tiene que haber pagado {dineroFicha(correspondeObra)}</b>
                          <span>{correspondeObra > cuenta.anticipo + 0.5 ? <>Lo hecho ({pct}% de {dineroFicha(cuenta.totalActualizado)}) supera la seña de {dineroFicha(cuenta.anticipo)}</> : <>La seña del {PCT_ANTICIPO}% ({dineroFicha(cuenta.anticipo)}) cubre el trabajo hasta ese monto</>}</span>
                          <span>Ya pagó {dineroFicha(cuenta.cobrado)} → {falta > 0.5 ? <strong className="pend">falta cobrar {dineroFicha(falta)}</strong> : <strong className="ok">está al día</strong>}{cuenta.gastoExtraPendiente > 0.5 ? ` (más ${dineroFicha(cuenta.gastoExtraPendiente)} de gastos a reintegrar)` : ''}</span>
                        </div>
                      )
                    })()}
                  </div>
                  </>}

                  <label className="formFull">
                    Detalle del trabajo realizado
                    <textarea
                      rows={3}
                      value={formularioAvance.descripcion}
                      onChange={(evento) =>
                        actualizarAvance(
                          'descripcion',
                          evento.target.value,
                        )
                      }
                      placeholder="Descripción, observaciones o pendientes..."
                    />
                  </label>

                  <label className="formFull">
                    Foto (opcional)
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(evento) =>
                        setFotoAvance(evento.target.files?.[0] ?? null)
                      }
                    />
                    {fotoAvance && (
                      <small>
                        {fotoAvance.name}{' '}
                        <button
                          type="button"
                          className="editButton"
                          onClick={() => setFotoAvance(null)}
                        >
                          Quitar
                        </button>
                      </small>
                    )}
                  </label>
                </div>

                {errorAvances && (
                  <p className="loginError">{errorAvances}</p>
                )}

                <div className="formActions">
                  <button
                    type="submit"
                    className="newButton"
                    disabled={guardandoAvance}
                  >
                    {guardandoAvance
                      ? 'Guardando...'
                      : editandoAvanceId
                        ? 'Guardar cambios'
                        : 'Guardar avance'}
                  </button>
                </div>
              </form>
  )

  return (
    <div className="obrasPage">
      {/* soloVentanas: la lista la muestra Trabajos; acá solo se abre la ficha de la obra. */}
      {!soloVentanas && <>
      {!embebido && <div className="pageHeader">
        <div>
          <p className="subtitle">GESTIÓN DE TRABAJOS</p>
          <h2>Obras</h2>
          <p className="welcome">
            Las obras nacen de un presupuesto aceptado
          </p>
        </div>
      </div>}

      {grupo && !cargando && !error && (() => {
        const delGrupo = obrasVisibles.filter((o) => (grupo === 'terminadas' ? obraTerminada(o) : !obraTerminada(o)))
        const hoy = delGrupo.reduce((s, o) => s + (cuentas[o.id]?.pendienteHoy ?? 0), 0)
        const saldo = delGrupo.reduce((s, o) => s + (cuentas[o.id]?.saldo ?? 0), 0)
        const valor = delGrupo.reduce((s, o) => s + (economia[o.id]?.valor ?? 0), 0)
        const cobrado = delGrupo.reduce((s, o) => s + (economia[o.id]?.cobrado ?? 0), 0)
        const conSaldo = delGrupo.filter((o) => (cuentas[o.id]?.saldo ?? 0) > 0.5).length
        // Para hacer hoy: obras con plata a cobrar ya, o con cambios esperando aprobación.
        const tareas = delGrupo
          .map((o) => {
            const aCobrar = cuentas[o.id]?.pendienteHoy ?? 0
            const porAprobar = avisosBase.datos[o.id]?.adicPendientes ?? 0
            if (aCobrar > 0.5) return { o, texto: `A cobrar hoy ${dineroFicha(aCobrar)}`, cobrar: true, orden: -aCobrar }
            if (porAprobar > 0) return { o, texto: `${porAprobar} cambio${porAprobar === 1 ? '' : 's'} por aprobar`, cobrar: false, orden: 0 }
            return null
          })
          .filter((t): t is { o: Obra; texto: string; cobrar: boolean; orden: number } => !!t)
          .sort((a, b) => a.orden - b.orden)
        return (
          <section className="sgWrap">
            <button type="button" className={`trbResumen${verNumeros ? ' abierto' : ''}`} aria-expanded={verNumeros} onClick={() => setVerNumeros((v) => !v)}>
              <span>📊 {grupo === 'terminadas'
                ? <>Falta cobrar <b>{dineroFicha(saldo)}</b> en {conSaldo} obra{conSaldo === 1 ? '' : 's'}</>
                : <>A cobrar hoy <b>{dineroFicha(hoy)}</b> · {delGrupo.length} obra{delGrupo.length === 1 ? '' : 's'} en curso</>}</span>
              <i className="trbFlecha">›</i>
            </button>
            {verNumeros && (
              <div className="trbNumeros">
                <div><small>VALOR DE LAS OBRAS</small><b>{dineroFicha(valor)}</b><span>{delGrupo.length} obra{delGrupo.length === 1 ? '' : 's'}</span></div>
                <div><small>COBRADO</small><b>{dineroFicha(cobrado)}</b><span>hasta hoy</span></div>
                <div><small>A COBRAR HOY</small><b>{dineroFicha(hoy)}</b><span>según el avance</span></div>
                <div><small>SALDO TOTAL</small><b>{dineroFicha(saldo)}</b><span>{conSaldo} con saldo</span></div>
              </div>
            )}
            {grupo === 'en_obra' && tareas.length > 0 && (
              <div className="trbHacer">
                <h3>🔥 Para hacer hoy <span>{tareas.length}</span></h3>
                {tareas.map(({ o, texto, cobrar }) => (
                  <div className="trbTarea" key={o.id}>
                    <i aria-hidden="true" />
                    <button type="button" className="trbTareaInfo" onClick={() => abrirSeguimiento(o)}>
                      <b>{o.nombre_obra}</b>
                      <small>{texto} · {obtenerCliente(o.cliente_id)}</small>
                    </button>
                    {cobrar
                      ? <button type="button" className="trbMini osc" onClick={() => cobrarObra(o)}>💵 Cobrar</button>
                      : <button type="button" className="trbMini cl" onClick={() => { abrirSeguimiento(o); setSeguTab('adicionales') }}>Ver</button>}
                  </div>
                ))}
              </div>
            )}
          </section>
        )
      })()}

      {!embebido && <div className="crmToolbar">
        {busquedaExterna == null && <div className="crmFiltros">
          <input
            type="search"
            placeholder="Buscar obra, cliente o localidad..."
            value={busqueda}
            onChange={(evento) => setBusqueda(evento.target.value)}
          />
          {!grupo && <select
            value={filtroEstado}
            onChange={(evento) => setFiltroEstado(evento.target.value as FiltroEstado)}
          >
            <option value="todos">Todos los estados</option>
            {OBRA_ESTADOS.map((e) => <option key={e.v} value={e.v}>{e.t}</option>)}
          </select>}
        </div>}
        {!esMovil && <VistaToggle vista={vista} onCambio={setVista} />}
      </div>}

      {cargando && <p>Cargando obras...</p>}
      {!cargando && !error && obrasEsperandoPresupuesto > 0 && grupo !== 'terminadas' && (
        <p className="gestionAyuda">
          {obrasEsperandoPresupuesto === 1
            ? 'Hay 1 obra que todavía no tiene presupuesto aceptado: está en ✏️ Armando (o en 📤 Enviados) hasta que el cliente lo acepte.'
            : `Hay ${obrasEsperandoPresupuesto} obras que todavía no tienen presupuesto aceptado: están en ✏️ Armando (o en 📤 Enviados) hasta que el cliente los acepte.`}
        </p>
      )}
      {error && <p className="loginError">{error}</p>}

      {!cargando && !error && obrasFiltradas.length === 0 && (
        <div className="empty obrasEmpty">
          <span>🏠</span>
          <h3>{grupo === 'terminadas' ? 'Todavía no hay obras terminadas' : obrasVisibles.length === 0 ? 'Todavía no hay obras en marcha' : grupo ? 'No hay obras en curso' : 'No encontramos obras'}</h3>
          <p>
            {grupo === 'terminadas'
              ? 'Cuando una obra se marca como finalizada pasa a esta pestaña.'
              : obrasVisibles.length === 0
                ? 'Una obra aparece acá cuando el cliente acepta su presupuesto.'
                : busqueda ? 'Probá con otra búsqueda.' : 'Las obras terminadas están en la pestaña Terminadas.'}
          </p>
        </div>
      )}

      {/* En el celular: lista hacia abajo con la etapa de cada obra */}
      {!cargando && !error && obrasFiltradas.length > 0 && (esMovil || embebido) && (
        <div className="trbLista">
          {obrasFiltradas.map((obra) => {
            const eco = economia[obra.id]
            const avisos = avisosDe(obra)
            const aCobrar = cuentas[obra.id]?.pendienteHoy ?? 0
            const saldo = cuentas[obra.id]?.saldo ?? eco?.pendiente ?? 0
            const est = estadoTrabajo('aceptado', obra, saldo)
            return (
              <div role="button" tabIndex={0} className="trbCard" key={obra.id} onClick={() => abrirSeguimiento(obra)} onKeyDown={(e) => { if (e.key === 'Enter') abrirSeguimiento(obra) }}>
                <div className="trbFila1">
                  <div><b>{obra.nombre_obra}</b><small>{obtenerCliente(obra.cliente_id)}{obra.localidad ? ` · ${obra.localidad}` : ''}</small></div>
                  <span className="trbMonto">{dineroFicha(eco?.valor ?? 0)}</span>
                </div>
                <VidaTrabajo estado={est} />
                {aCobrar > 0.5
                  ? <span className="trbCobrar">A cobrar hoy {dineroFicha(aCobrar)}</span>
                  : grupo === 'terminadas' && saldo > 0.5 && <span className="trbCobrar">Falta cobrar {dineroFicha(saldo)}</span>}
                {avisos.length > 0 && <small className="presuAvisos">⚠ {avisos.join(' · ')}</small>}
                <div className="trbFila2">
                  <PillTrabajo estado={est} extra={est === 'obra' ? `${Math.round(Number(obra.porcentaje_avance) || 0)}%` : est === 'terminado' ? 'falta cobrar' : undefined} />
                  {aCobrar > 0.5 || (grupo === 'terminadas' && saldo > 0.5)
                    ? <button type="button" className="trbMini osc" onClick={(e) => { e.stopPropagation(); cobrarObra(obra) }}>💵 Cobrar</button>
                    : <button type="button" className="trbMini cl" onClick={(e) => { e.stopPropagation(); abrirSeguimiento(obra) }}>Abrir</button>}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {!cargando && !error && obrasFiltradas.length > 0 && !esMovil && !embebido && vista === 'kanban' && (
        <div className="crmKanban">
          {OBRA_ESTADOS.map((s) => {
            const cols = obrasFiltradas.filter((o) => (o.estado ?? 'en_proceso') === s.v)
            return (
              <div className={`crmKanbanCol tope col-${claseObra(s.v)}`} key={s.v}>
                <div className="crmKanbanHead"><h3>{s.t}</h3><span className="cuenta">{cols.length}</span></div>
                <div className="crmKanbanBody">
                  {cols.length === 0 ? <div className="crmKanbanVacio">—</div> : cols.map((obra) => (
                    <div className="crmCard" key={obra.id} onClick={() => abrirSeguimiento(obra)} style={{ cursor: 'pointer' }}>
                      <div className="crmCardTop">
                        <div><h3>{obra.nombre_obra}</h3><p className="crmCardCli">{obtenerCliente(obra.cliente_id)}</p></div>
                        <span className={`crmBadge est-${claseObra(obra.estado)}`}>{etiquetaObra(obra.estado)}</span>
                      </div>
                      <div className="crmCardMeta">
                        <span>{obra.localidad || 'Sin localidad'}</span>
                        <span>{Math.round(Number(obra.porcentaje_avance || 0))}% avance</span>
                      </div>
                      <div className="crmBarra"><span style={{ width: `${Number(obra.porcentaje_avance || 0)}%` }} /></div>
                      <AvisosTarjeta avisos={avisosDe(obra)} />
                      <div className="crmCardEco">
                        <div><span>Valor</span><strong>{dineroFicha(economia[obra.id]?.valor ?? 0)}</strong></div>
                        <div><span>Cobrado</span><strong>{dineroFicha(economia[obra.id]?.cobrado ?? 0)}</strong></div>
                        <div><span>Saldo</span><strong className={(economia[obra.id]?.pendiente ?? 0) > 0 ? 'pend' : ''}>{dineroFicha(economia[obra.id]?.pendiente ?? 0)}</strong></div>
                      </div>
                      {(economia[obra.id]?.extras ?? 0) > 0.5 && <small className="presuDesglose">Obra {dineroFicha(economia[obra.id].obra)} + extras {dineroFicha(economia[obra.id].extras)}</small>}
                      <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--mova-muted)', textAlign: 'right' }}>Tocá para abrir la ficha →</p>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {!cargando && !error && obrasFiltradas.length > 0 && !esMovil && !embebido && vista === 'lista' && (
        <div className="crmListaWrap">
          <table className="crmLista">
            <thead><tr><th>Obra</th><th>Cliente</th><th>Avance</th><th>Valor</th><th>Cobrado</th><th>Saldo</th><th>Estado</th></tr></thead>
            <tbody>
              {obrasFiltradas.map((obra) => (
                <tr key={obra.id} onClick={() => abrirSeguimiento(obra)}>
                  <td><strong>{obra.nombre_obra}</strong></td>
                  <td>{obtenerCliente(obra.cliente_id)}</td>
                  <td>{Math.round(Number(obra.porcentaje_avance || 0))}%</td>
                  <td>{dineroFicha(economia[obra.id]?.valor ?? 0)}</td>
                  <td>{dineroFicha(economia[obra.id]?.cobrado ?? 0)}</td>
                  <td>{dineroFicha(economia[obra.id]?.pendiente ?? 0)}{(economia[obra.id]?.extras ?? 0) > 0.5 && <small className="presuDesglose">incl. extras {dineroFicha(economia[obra.id].extras)}</small>}</td>
                  <td><span className={`crmBadge est-${claseObra(obra.estado)}`}>{etiquetaObra(obra.estado)}</span><AvisosTarjeta avisos={avisosDe(obra)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>}

      {obraSeguimiento && (
        <div className="modalOverlay">
          <div className="modalCard obraSeguimientoModal">
            {/* Encabezado del color de la etapa (igual que el editor del presupuesto): dónde está, números clave y pestañas */}
            {(() => {
              const fin = obraTerminada(obraSeguimiento)
              const c = cuentas[obraSeguimiento.id]
              const av = Math.round(avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance))
              const pestanas: [TabSeguimiento, string][] = [['resumen', '📊 Obra'], ...(presupuestoAceptado ? [['finanzas', '💵 Cobros']] as [TabSeguimiento, string][] : []), ['personal', '👷 Personal'], ['timeline', presupuestoAceptado ? '📷 Fotos y notas' : '🕒 Avances']]
              return <div className={`oeCab et-${fin ? 'ter' : 'obr'}`}>
                <div className="oeCabTop">
                  <span className="oeDona"><DonaAvance pct={av} size={50} /></span>
                  <div className="oeCabTit">
                    <small>{fin ? '✅ ' : '🏗️ '}{etiquetaEstado(estadoMostrado(obraSeguimiento)).toUpperCase()} · {av}%</small>
                    <h2>{obraSeguimiento.nombre_obra}</h2>
                    <span>{obtenerCliente(obraSeguimiento.cliente_id)}</span>
                  </div>
                  <div className="oeCabAcc">
                    {puedeInformeIA && <button type="button" title="Mensaje de avance para el cliente, escrito con IA" onClick={() => setInformeIA(obraSeguimiento)}>✨ Informe</button>}
                    <div className="fichaMenuWrap">
                      <button type="button" aria-label="Más opciones" aria-expanded={menuFicha} onClick={() => setMenuFicha((v) => !v)}>⋯</button>
                      {menuFicha && <div className="fichaMenu" role="menu">
                        <button type="button" role="menuitem" onClick={() => { setMenuFicha(false); setObraEditando(obraSeguimiento); setMostrarFormulario(true) }}>✏️ Editar datos de la obra</button>
                        {onVerPresupuesto && presupuestoAceptado && <button type="button" role="menuitem" onClick={() => { setMenuFicha(false); onVerPresupuesto(presupuestoAceptado.id) }}>📋 Ficha del presupuesto (duplicar, estado, eliminar)</button>}
                        <button type="button" role="menuitem" className="peligro" disabled={eliminandoObra === obraSeguimiento.id} onClick={() => { setMenuFicha(false); void eliminarObra(obraSeguimiento) }}>{eliminandoObra === obraSeguimiento.id ? 'Revisando...' : '🗑 Eliminar obra'}</button>
                      </div>}
                    </div>
                    <button type="button" aria-label="Cerrar" onClick={cerrarSeguimiento}>×</button>
                  </div>
                </div>
                <div className="pvPasos" role="group" aria-label="Etapa de la obra (tocá para cambiarla)">
                  {[['Armando', 0], ['Enviado', 1], ['En obra', 2], ['Terminado', 3]].map(([t, i]) => {
                    // Sin presupuesto aceptado, la etapa es la del presupuesto (armando o enviado).
                    const actual = !presupuestoAceptado && presEnCurso ? (presEnCurso.estado === 'enviado' ? 1 : 0) : fin ? 3 : 2
                    const n = Number(i)
                    const puede = !!presupuestoAceptado && n !== actual
                    return <button key={t} type="button" className={`pvPaso ${n < actual ? 'ok' : n === actual ? 'on' : ''}`} disabled={!puede} aria-current={n === actual ? 'step' : undefined}
                      onClick={() => { setErrorEtapa(''); setEtapaPedida(n) }}>{n < actual ? '✓ ' : ''}{t}</button>
                  })}
                </div>
                {etapaPedida != null && (() => {
                  const NOMBRES = ['Armando', 'Enviado', 'En obra', 'Terminado']
                  const que = etapaPedida === 0 ? 'El presupuesto vuelve a borrador (deja de estar aceptado) y se abre para que lo edites. La obra y lo cargado en ella no se borran.'
                    : etapaPedida === 1 ? 'El presupuesto vuelve a "enviado" (deja de estar aceptado). La obra y lo cargado en ella no se borran.'
                    : etapaPedida === 3 ? `La obra queda terminada al 100%${usaItems.current ? ' (todos los ítems al 100%)' : ''}.`
                    : 'La obra vuelve a estar en proceso.'
                  return <div className="modalOverlay etConfirmFondo" onClick={(e) => { if (e.target === e.currentTarget && !cambiandoEtapa) setEtapaPedida(null) }}>
                    <div className="etConfirm" role="alertdialog" aria-modal="true" aria-label="Confirmar cambio de estado">
                      <b>¿Estás seguro?</b>
                      <p>Se cambia el estado a <strong>«{NOMBRES[etapaPedida]}»</strong>.</p>
                      <small>{que}</small>
                      {errorEtapa && <p className="loginError">{errorEtapa}</p>}
                      <div className="etConfirmAcc">
                        <button type="button" className="cancelButton" disabled={cambiandoEtapa} onClick={() => setEtapaPedida(null)}>No</button>
                        <button type="button" className="newButton" disabled={cambiandoEtapa} onClick={() => void cambiarEtapa(etapaPedida)}>{cambiandoEtapa ? 'Cambiando…' : 'Sí, cambiar'}</button>
                      </div>
                    </div>
                  </div>
                })()}
                {presupuestoAceptado && c && <div className="pvNums">
                  <div><small>VALOR OBRA</small><b>{dineroFicha(c.valor + c.extras)}</b></div>
                  <button type="button" title="Ver el detalle: lo que suma y lo que resta" onClick={() => setVerGanancia(true)}><small>VAS A GANAR ›</small><b>{gananciaObra == null ? '…' : dineroFicha(gananciaObra)}</b></button>
                  <button type="button" onClick={() => setSeguTab('finanzas')}><small>{c.pendienteHoy > 0.5 ? 'COBRAR HOY' : 'TE DEBE'}</small><b>{dineroFicha(c.pendienteHoy > 0.5 ? c.pendienteHoy : c.saldo)}</b></button>
                </div>}
                <div className="pvTabs" role="tablist">
                  {pestanas.map(([v, t]) => <button key={v} type="button" role="tab" aria-selected={seguTab === v} className={seguTab === v ? 'on' : ''} onClick={() => setSeguTab(v)}>{t}</button>)}
                </div>
              </div>
            })()}

            {!presupuestoAceptado && seguTab !== 'resumen' && (() => {
              const aviso = avisoSinAceptar()
              return aviso && <button type="button" className="oeSinAceptar" onClick={aviso.abrir}><span aria-hidden>⚠️</span><span>{aviso.texto}</span><b>›</b></button>
            })()}

            {!['resumen', 'finanzas', 'personal', 'timeline'].includes(seguTab) && (
              <div className="fichaVolver">
                <button type="button" onClick={() => setSeguTab('resumen')}>‹ Volver a la obra</button>
                <span>{TITULO_SECCION[seguTab as Exclude<TabSeguimiento, 'resumen'>]}</span>
              </div>
            )}

            {seguTab === 'finanzas' && <EconomiaObra key={obraSeguimiento.id} cuenta={cuenta} presupuestoId={presupuestoAceptado?.id ?? null} abrirCobro={abrirCobro} obraId={obraSeguimiento.id} onGenerarPdf={() => setInformeObra(obraSeguimiento)} onInformePagos={() => setInformePagos(obraSeguimiento)} onCambio={() => setActualizacion(v => v + 1)} />}

            {seguTab === 'adicionales' && <AdicionalesObra key={obraSeguimiento.id} abrir={abrirAdic} obraId={obraSeguimiento.id} onCambio={() => setActualizacion(v => v + 1)} />}

            {seguTab === 'personal' && <PersonalObra key={obraSeguimiento.id} abrir={abrirPersonal} onCambio={() => setRefrescoResumen((v) => v + 1)} obraId={obraSeguimiento.id} avance={avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance)} />}

            {seguTab === 'rentabilidad' && <RentabilidadObra key={obraSeguimiento.id} obraId={obraSeguimiento.id} avance={avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance)} estado={obraSeguimiento.estado ?? undefined} />}

            {menuRegistrar && <MenuRegistrar onElegir={elegirRegistro} onCerrar={() => setMenuRegistrar(false)} />}
            {compraRapida && <CompraRapida obraId={obraSeguimiento.id} onCerrar={() => setCompraRapida(false)} onGuardado={() => { setCompraRapida(false); setRefrescoResumen((v) => v + 1); avisoGuardado('Gasto guardado') }} />}

            {seguTab === 'resumen' && <ResumenObra
              key={`${obraSeguimiento.id}-${refrescoResumen}`}
              obraId={obraSeguimiento.id}
              estado={obraSeguimiento.estado}
              avance={avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance)}
              avances={avances}
              cargandoAvances={cargandoAvances}
              tienePresupuesto={!!presupuestoAceptado}
              cuenta={cuenta}
              cargandoCuenta={cargandoCuenta}
              dinero={dineroFicha}
              onIr={setSeguTab}
              presupuesto={presupuestoAceptado ? { id: presupuestoAceptado.id, titulo: presupuestoAceptado.titulo } : null}
              onRegistrarCobro={() => elegirRegistro('cobro')}
              revision={actualizacion}
              secciones={{
                ...(presupuestoAceptado ? { documento: <PanelPresupuestoObra modo="ajustes" obra={obraSeguimiento} cliente={obtenerCliente(obraSeguimiento.cliente_id)} version={docVersion + actualizacion} onVerDocumento={() => setInformeObra(obraSeguimiento)} onRegistrarCobro={() => elegirRegistro('cobro')} /> } : {}),
                ...(presupuestoAceptado ? { finanzas: <EconomiaObra key={obraSeguimiento.id} cuenta={cuenta} presupuestoId={presupuestoAceptado.id} obraId={obraSeguimiento.id} onGenerarPdf={() => setInformeObra(obraSeguimiento)} onInformePagos={() => setInformePagos(obraSeguimiento)} onCambio={() => setActualizacion((v) => v + 1)} /> } : {}),
                informe: <InformeFotos key={obraSeguimiento.id} obraId={obraSeguimiento.id} obra={obraSeguimiento.nombre_obra} cliente={obtenerCliente(obraSeguimiento.cliente_id)} avance={avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance)} />,
                personal: <PersonalObra key={obraSeguimiento.id} onCambio={() => setActualizacion((v) => v + 1)} obraId={obraSeguimiento.id} avance={avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance)} />,
                accesos: <AccesosObra key={obraSeguimiento.id} obraId={obraSeguimiento.id} cliente={obtenerCliente(obraSeguimiento.cliente_id)} obra={obraSeguimiento.nombre_obra} ubicacion={[obraSeguimiento.direccion, obraSeguimiento.localidad].filter(Boolean).join(', ') || null} />,
                rentabilidad: <RentabilidadObra key={`${obraSeguimiento.id}-${actualizacion}`} obraId={obraSeguimiento.id} avance={avanceEfectivo(obraSeguimiento.estado, obraSeguimiento.porcentaje_avance)} estado={obraSeguimiento.estado ?? undefined} />,
              }}
              lineaAvances={presupuestoAceptado
                ? <PanelAvance porItems={avanceItems} avanceObra={Number(obraSeguimiento.porcentaje_avance) || 0}
                    cuenta={cuenta ? { anticipo: cuenta.anticipo, corresponde: cuenta.corresponde, totalActualizado: cuenta.totalActualizado } : null}
                    onBitacora={() => setSeguTab('timeline')} onInforme={puedeInformeIA && avances.length > 0 ? () => setInformeIA(obraSeguimiento) : undefined} />
                : <LineaAvances
                avances={avances}
                cargando={cargandoAvances}
                terminada={obraTerminada(obraSeguimiento)}
                onTocar={(id) => { const a = avances.find((x) => x.id === id); if (a) editarAvance(a) }}
                onNuevo={(pct) => abrirNuevoAvance(pct)}
                onInforme={puedeInformeIA ? () => setInformeIA(obraSeguimiento) : undefined}
                onVerTodo={() => setSeguTab('timeline')}
              />}
              presupuestoSinAceptar={avisoSinAceptar()}
            >
              {presupuestoAceptado && <PresupuestoVivoObra key={`${obraSeguimiento.id}-${vueltaItems}`} obraId={obraSeguimiento.id} onCambio={() => setActualizacion((v) => v + 1)} onVerHistorial={() => setSeguTab('adicionales')} onGanancia={setGananciaObra}
                avanceObra={Number(obraSeguimiento.porcentaje_avance) || 0} onAvanceItems={setAvanceItems} onAvanceCambiado={(a) => void guardarAvanceItems(a)} />}
            </ResumenObra>}

            {/* Hoja de abajo: enviar el PDF al cliente sin salir de la obra */}
            {hojaEnviar && presupuestoAceptado && createPortal(
              <div className="oeHojaFondo" onClick={() => setHojaEnviar(false)}>
                <div className="oeHoja" role="dialog" aria-modal="true" aria-label="Enviar al cliente" onClick={(e) => e.stopPropagation()}>
                  <div className="oeHojaCab">
                    <h3>📤 Enviar al cliente</h3>
                    <button type="button" className="fichaIcono" aria-label="Cerrar" onClick={() => setHojaEnviar(false)}>×</button>
                  </div>
                  <PanelPresupuestoObra modo="enviar" obra={obraSeguimiento} cliente={obtenerCliente(obraSeguimiento.cliente_id)} version={docVersion + actualizacion}
                    onVerDocumento={() => { setHojaEnviar(false); setInformeObra(obraSeguimiento) }}
                    onRegistrarCobro={() => { setHojaEnviar(false); elegirRegistro('cobro') }} />
                </div>
              </div>,
              document.body,
            )}

            {/* Hoja de abajo: cargar o corregir un avance sin salir de la obra */}
            {seguTab === 'resumen' && mostrarNuevoAvance && createPortal(
              <div className="oeHojaFondo" onClick={() => { setMostrarNuevoAvance(false); setEditandoAvanceId(null) }}>
                <div className="oeHoja" role="dialog" aria-modal="true" aria-label={editandoAvanceId ? 'Corregir avance' : 'Cargar avance'} onClick={(e) => e.stopPropagation()}>
                  <div className="oeHojaCab">
                    <h3>{editandoAvanceId ? '✏️ Corregir avance' : '🏗️ Cargar avance'}</h3>
                    <button type="button" className="fichaIcono" aria-label="Cerrar" onClick={() => { setMostrarNuevoAvance(false); setEditandoAvanceId(null) }}>×</button>
                  </div>
                  {formAvance}
                  {editandoAvanceId != null && (() => {
                    const a = avances.find((x) => x.id === editandoAvanceId)
                    return a ? <button type="button" className="oeBorrar" onClick={() => void eliminarAvance(a)}>🗑 Eliminar este avance</button> : null
                  })()}
                </div>
              </div>,
              document.body,
            )}

            {/* Presupuesto y documento: enviar, link de pago, comprobantes, editar, formas de pago… */}
            {seguTab === 'documento' && presupuestoAceptado && (
              <PresupuestoDocumento presupuesto={{ id: presupuestoAceptado.id, titulo: presupuestoAceptado.titulo }} cuenta={cuenta} dinero={dineroFicha}>
                <PanelPresupuestoObra
                  obra={obraSeguimiento}
                  cliente={obtenerCliente(obraSeguimiento.cliente_id)}
                  version={docVersion + actualizacion}
                  onVerDocumento={() => setInformeObra(obraSeguimiento)}
                  onEditarPresupuesto={onVerPresupuesto ? (id) => setEditarPresupuestoId(id) : undefined}
                  onRegistrarCobro={() => elegirRegistro('cobro')}
                />
              </PresupuestoDocumento>
            )}

            {seguTab === 'accesos' && <AccesosObra key={obraSeguimiento.id} obraId={obraSeguimiento.id} cliente={obtenerCliente(obraSeguimiento.cliente_id)} obra={obraSeguimiento.nombre_obra} ubicacion={[obraSeguimiento.direccion, obraSeguimiento.localidad].filter(Boolean).join(', ') || null} />}

            {seguTab === 'timeline' && (<>
            <div className="seguimientoAcciones">
              <div>
                <h3>Estados y avances</h3>
                <p>Historial de estados y trabajos realizados. Podés editar un avance si te equivocaste al cargarlo.</p>
              </div>

              <button
                type="button"
                className="newButton"
                onClick={() => {
                  setFotoAvance(null)
                  if (mostrarNuevoAvance) {
                    setMostrarNuevoAvance(false)
                    setEditandoAvanceId(null)
                  } else {
                    setEditandoAvanceId(null)
                    setFormularioAvance({
                      ...avanceInicial,
                      fecha: new Date().toISOString().slice(0, 10),
                      estado: (obraSeguimiento?.estado as EstadoObra) ?? 'en_proceso',
                      porcentaje: Number(obraSeguimiento?.porcentaje_avance || 0),
                    })
                    setMostrarNuevoAvance(true)
                  }
                }}
              >
                {mostrarNuevoAvance
                  ? 'Cancelar'
                  : '+ Agregar avance'}
              </button>
            </div>

            {mostrarNuevoAvance && seguTab === 'timeline' && formAvance}

            {/* Estado de cuenta: los mismos números que el documento */}
            {!presupuestoAceptado ? null : cargandoCuenta ? <p role="status">Cargando cuenta…</p> : errorCuenta ? <p role="alert">{errorCuenta}</p> : cuenta && <CuentaObraResumen cuenta={cuenta} dinero={dineroFicha} />}

            <div className="obraTimeline">
              {cargandoAvances && <p>Cargando avances...</p>}

              {!mostrarNuevoAvance && errorAvances && (
                <p className="loginError">{errorAvances}</p>
              )}

              {!cargandoAvances &&
                !errorAvances &&
                avances.length === 0 && (
                  <div className="empty seguimientoEmpty">
                    <span>🕐</span>
                    <h3>Todavía no hay avances</h3>
                    <p>
                      Agregá el primer movimiento de esta obra.
                    </p>
                  </div>
                )}

              {!cargandoAvances &&
                avances.map((avance) => {
                  const paso = cuenta?.linea.find((p) => p.avanceId === avance.id)
                  return (
                  <article
                    className="timelineItem"
                    key={avance.id}
                  >
                    <span className="timelinePunto" />

                    <div className="timelineContenido">
                      <div className="timelineEncabezado">
                        <div>
                          <time>
                            {formatearFecha(avance.fecha)}
                          </time>
                          <h4>{avance.titulo}</h4>
                        </div>

                        <div className="timelineAcciones">
                          <span className={`crmBadge est-${claseEstado(Number(avance.porcentaje) >= 100 ? (avance.estado === 'observacion' ? 'observacion' : 'finalizada') : 'en_proceso')}`}>
                            {Number(avance.porcentaje) >= 100 ? (avance.estado === 'observacion' ? 'Finalizada en observación' : 'Finalizada') : 'En proceso'} · {avance.porcentaje}%
                          </span>
                          <button type="button" className="editButton" onClick={() => editarAvance(avance)}>Editar</button>
                          <button type="button" className="adicNo avanceBorrar" aria-label="Eliminar avance" title="Eliminar avance" onClick={() => void eliminarAvance(avance)}>🗑</button>
                        </div>
                      </div>

                      {avance.descripcion && (
                        <p>{avance.descripcion}</p>
                      )}

                      {(() => {
                        const fotosDelAvance = imagenes.filter((imagen) => imagen.avance_id === avance.id)
                        if (fotosDelAvance.length === 0) return null
                        return (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}>
                            {fotosDelAvance.map((imagen) => (
                              <a key={imagen.id} href={imagen.url} target="_blank" rel="noreferrer">
                                {imagen.url && (
                                  <img
                                    src={imagen.url}
                                    alt="Foto del avance"
                                    style={{
                                      width: '72px',
                                      height: '72px',
                                      objectFit: 'cover',
                                      borderRadius: '8px',
                                      border: '1px solid #e2e5e9',
                                    }}
                                  />
                                )}
                              </a>
                            ))}
                          </div>
                        )
                      })()}

                      {paso && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px', marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed #e2e5e9', fontSize: '13px', color: '#64748b' }}>
                          <span>{paso.importe < -0.5 ? 'Este avance resta' : 'Este avance suma'} <strong style={{ color: paso.importe < -0.5 ? '#b42318' : '#101318' }}>{dineroFicha(Math.abs(paso.importe))}</strong></span>
                          <span>A pagar hasta acá <strong style={{ color: '#101318' }}>{dineroFicha(paso.acumulado)}</strong></span>
                          <strong style={{ color: paso.estado === 'ok' ? '#1f7a4d' : '#c2410c' }}>{paso.estado === 'ok' ? '✓ Al día' : `⚠ Falta ${dineroFicha(paso.falta)}`}</strong>
                        </div>
                      )}
                    </div>
                  </article>
                  )
                })}
            </div>
            </>)}

            {/* Siempre a mano: enviar al cliente y registrar */}
            <div className="obraBarraAbajo">
              {presupuestoAceptado && <button type="button" className="enviar" onClick={() => setHojaEnviar(true)}>📤 Enviar al cliente</button>}
              <button type="button" className="registrar" onClick={() => setMenuRegistrar(true)}>＋ Registrar</button>
            </div>
          </div>
        </div>
      )}
      {mostrarFormulario && (
        <NuevaObra
          clientes={clientes}
          obra={obraEditando}
          onCancelar={cerrarFormulario}
          onGuardada={obraGuardada}
        />
      )}

      {informeIA && <InformeObraIA obraId={informeIA.id} obra={informeIA.nombre_obra} onCerrar={() => setInformeIA(null)} />}

      {verGanancia && obraSeguimiento && <DetalleGanancia obraId={obraSeguimiento.id} obra={obraSeguimiento.nombre_obra} onCerrar={() => setVerGanancia(false)} />}
      {informePagos && (
        <VistaPreviaPdf titulo={`Informe de pagos · ${informePagos.nombre_obra}`} onCerrar={() => setInformePagos(null)}
          generar={async () => {
            const cli = obtenerCliente(informePagos.cliente_id)
            const datos = await cargarDocumentoObra(informePagos, cli)
            const linkPago = await asegurarLinkPago(datos).catch(() => null)
            if (!datos.estado) throw new Error('No se pudo calcular el estado de cuenta de la obra.')
            const blob = await generarPdfInformePagos({ id: datos.id, cliente: cli, obra: informePagos.nombre_obra, titulo: datos.titulo, estado: datos.estado, linkPago })
            return { blob, nombre: nombreArchivo(cli, informePagos.nombre_obra, datos.id, 'Informe de pagos', datos.descripcion, datos.titulo) }
          }} />
      )}
      {informeObra && (
        <EstadoObraPDF
          key={`${informeObra.id}-${docVersion}`}
          obra={informeObra}
          cliente={obtenerCliente(informeObra.cliente_id)}
          onCerrar={() => { setInformeObra(null); setActualizacion((v) => v + 1) }}
        />
      )}
      {editarPresupuestoId != null && (
        <EditarPresupuestoObra
          presupuestoId={editarPresupuestoId}
          onCerrar={() => setEditarPresupuestoId(null)}
          onGuardado={() => { avisoGuardado('Presupuesto guardado'); setEditarPresupuestoId(null); setActualizacion((v) => v + 1); setRefrescoResumen((v) => v + 1); setDocVersion((v) => v + 1) }}
        />
      )}
    </div>
  )
}

// Valor = presupuesto aceptado + cambios/adicionales aprobados (sin Gasto extra,
// que es un reintegro aparte). Saldo = valor − cobrado. Igual que el documento.
function calcularEconomia(
  presupuestos: Array<{ id: number; obra_id: number | null; total: number | string; estado: string; activo: boolean }>,
  adicionales: Array<{ obra_id: number | null; importe: number | string; estado: string; tipo?: string | null }>,
  pagos: Array<{ monto: number | string; obra_id: number | null; presupuesto_id: number | null }>,
): Record<number, ResumenEco> {
  const mapa: Record<number, ResumenEco> = {}
  const asegurar = (id: number) => (mapa[id] ??= { valor: 0, cobrado: 0, pendiente: 0, obra: 0, extras: 0 })
  // Presupuesto -> obra (para atribuir pagos por presupuesto)
  const obraDePresupuesto: Record<number, number> = {}
  for (const p of presupuestos) {
    if (p.obra_id == null) continue
    obraDePresupuesto[p.id] = p.obra_id
    if (p.activo !== false && p.estado === 'aceptado') asegurar(p.obra_id).valor += Number(p.total) || 0
  }
  for (const a of adicionales) {
    if (a.obra_id == null || a.estado !== 'aprobado') continue
    // Gasto extra aprobado = adelantado y sin devolver: se suma aparte al saldo.
    if (a.tipo === 'gasto_extra') asegurar(a.obra_id).extras += Math.abs(Number(a.importe) || 0)
    else asegurar(a.obra_id).valor += Number(a.importe) || 0
  }
  for (const pago of pagos) {
    const obraId = pago.obra_id ?? (pago.presupuesto_id != null ? obraDePresupuesto[pago.presupuesto_id] : undefined)
    if (obraId == null) continue
    asegurar(obraId).cobrado += Number(pago.monto) || 0
  }
  for (const id of Object.keys(mapa)) {
    const eco = mapa[Number(id)]
    eco.obra = Math.max(0, eco.valor - eco.cobrado)
    eco.pendiente = eco.obra + eco.extras
  }
  return mapa
}

// Montos redondos sin ",00" ($ 1.800.000); si hay centavos se muestran ($ 1.800.000,50).
function dineroFicha(valor: number) {
  const redondo = Math.abs(valor - Math.round(valor)) < 0.005
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: redondo ? 0 : 2,
    maximumFractionDigits: redondo ? 0 : 2,
  }).format(redondo ? Math.round(valor) : valor)
}

function fechaFicha(fecha: string | null) {
  return fecha
    ? new Date(`${fecha.slice(0, 10)}T00:00:00`).toLocaleDateString('es-AR')
    : 'Sin fecha'
}

type AdicionalMovimiento = {
  id: number
  fecha: string
  tipo: string
  descripcion: string | null
  motivo: string | null
  importe: number
  estado: string
}

const TIPOS_ADIC: Record<string, string> = {
  adicional: 'Adicional', producto: 'Producto extra', servicio: 'Servicio extra', cambio: 'Cambio de alcance',
  gasto_extra: 'Gasto extra', ajuste: 'Ajuste', bonificacion: 'Bonificación',
}
const ESTADO_ADIC_CLASE: Record<string, string> = {
  aprobado: 'adicBadge aprobado', pagado: 'adicBadge aprobado', rechazado: 'adicBadge rechazado', pendiente: 'adicBadge pendiente',
}
const ESTADO_ADIC_LABEL: Record<string, string> = {
  aprobado: 'Aprobado', pagado: 'Pagado', rechazado: 'Rechazado', pendiente: 'Pendiente',
}

// Pestaña Finanzas, simplificada: solo registrar los cobros del cliente y ver
// los movimientos de Adicionales (se editan en esa pestaña). El documento con
// todo (presupuesto, pagos y estado de la obra) se abre con el botón de arriba.
function EconomiaObra({ obraId, cuenta, presupuestoId, onGenerarPdf, onInformePagos, onCambio, abrirCobro = 0 }: { obraId: number; cuenta: EstadoPresupuesto | null; presupuestoId: number | null; onGenerarPdf: () => void; onInformePagos?: () => void; onCambio: () => void; abrirCobro?: number }) {
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [cobros, setCobros] = useState<{ id: number; monto: number; fecha: string; medio_pago: string | null; referencia: string | null }[]>([])
  const [movimientos, setMovimientos] = useState<AdicionalMovimiento[]>([])
  const [mostrarCobro, setMostrarCobro] = useState(false)
  const [cobroForm, setCobroForm] = useState({ monto: '', fecha: new Date().toISOString().slice(0, 10), medio_pago: 'transferencia', referencia: '' })
  const [guardandoCobro, setGuardandoCobro] = useState(false)
  // Cobro que se está corrigiendo (null = cobro nuevo).
  const [editandoCobro, setEditandoCobro] = useState<number | null>(null)
  const cobroVacio = () => ({ monto: '', fecha: new Date().toISOString().slice(0, 10), medio_pago: 'transferencia', referencia: '' })
  function editarCobro(c: { id: number; monto: number; fecha: string; medio_pago: string | null; referencia: string | null }) {
    setEditandoCobro(c.id); setDestinoCobro('obra')
    setCobroForm({ monto: String(c.monto), fecha: (c.fecha ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10), medio_pago: c.medio_pago || 'transferencia', referencia: c.referencia ?? '' })
    setMostrarCobro(true)
    setTimeout(() => document.querySelector('[data-registrar]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100)
  }
  function cerrarCobro() { setMostrarCobro(false); setEditandoCobro(null); setCobroForm(cobroVacio()) }
  // A qué se aplica el cobro: al trabajo o a los gastos extra pendientes.
  const [destinoCobro, setDestinoCobro] = useState<'obra' | 'extras'>('obra')
  const [extrasPend, setExtrasPend] = useState<ExtraPendiente[]>([])
  const [extrasSel, setExtrasSel] = useState<number[]>([])
  useEffect(() => {
    if (!mostrarCobro) return
    void cargarExtrasPendientes(obraId).then((l) => { setExtrasPend(l); setExtrasSel(l.map((g) => g.id)) })
  }, [mostrarCobro, obraId, revision])
  const [formas, setFormas] = useState<FormasPago | null>(null)
  useEffect(() => { if (presupuestoId) void cargarFormasPago(Number(presupuestoId)).then(setFormas) }, [presupuestoId])
  // Abierto desde "Registrar": muestra el formulario de cobro.
  useEffect(() => {
    if (!abrirCobro || Date.now() - abrirCobro > 15000) return
    setMostrarCobro(true)
    setTimeout(() => document.querySelector('[data-registrar]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150)
  }, [abrirCobro])

  const extrasElegidos = extrasPend.filter((g) => extrasSel.includes(g.id))
  const reparto = destinoCobro === 'extras' ? repartirMonto(Number(cobroForm.monto) || 0, extrasElegidos) : null

  async function guardarCobro(e: FormEvent) {
    e.preventDefault()
    const monto = Number(cobroForm.monto)
    if (!(monto > 0)) return
    if (editandoCobro != null) {
      setGuardandoCobro(true)
      const { error: fallo } = await supabase.from('pagos').update({
        monto, fecha: cobroForm.fecha, medio_pago: cobroForm.medio_pago, referencia: cobroForm.referencia.trim() || null,
      }).eq('id', editandoCobro)
      setGuardandoCobro(false)
      if (fallo) { console.error(fallo); window.alert('No se pudo guardar el cambio del cobro.'); return }
      cerrarCobro()
      avisoGuardado('Cobro corregido')
      setRevision((v) => v + 1)
      onCambio()
      return
    }
    if (destinoCobro === 'extras' && extrasElegidos.length) {
      setGuardandoCobro(true)
      const r = await aplicarCobroAExtras(obraId, monto, extrasElegidos, cobroForm)
      setGuardandoCobro(false)
      if (!r.ok) { window.alert(`No se pudo aplicar el cobro: ${r.error ?? ''}`); setRevision((v) => v + 1); onCambio(); return }
      setMostrarCobro(false); setDestinoCobro('obra')
      avisoGuardado(r.sobrante > 0.005 ? 'Gastos reintegrados y sobrante cobrado' : 'Gastos reintegrados')
      setCobroForm({ monto: '', fecha: new Date().toISOString().slice(0, 10), medio_pago: 'transferencia', referencia: '' })
      setRevision((v) => v + 1)
      onCambio()
      return
    }
    setGuardandoCobro(true)
    const { error: fallo } = await supabase.from('pagos').insert({
      obra_id: obraId, presupuesto_id: null, monto, fecha: cobroForm.fecha,
      medio_pago: cobroForm.medio_pago, referencia: cobroForm.referencia.trim() || null,
    })
    setGuardandoCobro(false)
    if (fallo) { console.error(fallo); window.alert('No se pudo registrar el cobro.'); return }
    setMostrarCobro(false)
    avisoGuardado('Cobro guardado')
    setCobroForm({ monto: '', fecha: new Date().toISOString().slice(0, 10), medio_pago: 'transferencia', referencia: '' })
    setRevision((v) => v + 1)
    onCambio()
  }

  async function eliminarCobro(id: number) {
    if (!confirmarEliminacion('¿Eliminar este cobro?')) return
    const { error: fallo } = await supabase.from('pagos').delete().eq('id', id)
    if (fallo) { console.error(fallo); window.alert('No se pudo eliminar el cobro.'); return }
    setRevision((v) => v + 1)
    onCambio()
  }

  useEffect(() => {
    let vigente = true
    async function cargar() {
      setCargando(true)
      setError('')
      const [finanzas, rAdic] = await Promise.all([
        leerFinanzasObra(obraId),
        supabase.from('adicionales').select('id,fecha,tipo,descripcion,motivo,importe,estado').eq('obra_id', obraId).order('fecha', { ascending: false }),
      ])
      if (!vigente) return
      setCobros(finanzas.cobros)
      if (rAdic.error) {
        console.error(rAdic.error)
        setError('No se pudieron cargar los movimientos de Adicionales.')
      } else {
        setMovimientos((rAdic.data ?? []).map((a: AdicionalMovimiento) => ({ ...a, importe: Number(a.importe) })))
      }
      setCargando(false)
    }
    void cargar().catch(fallo => { console.error(fallo); if (vigente) { setError('No se pudo cargar la cuenta. Reintentá.'); setCargando(false) } })
    return () => { vigente = false }
  }, [obraId, revision])

  return <section className="obraFotosSeccion" aria-label="Finanzas de la obra">
    <div className="seguimientoAcciones">
      <div><h3>Finanzas de la obra</h3><p>Registrá aquí los pagos del cliente. Si el pago es para devolverte gastos extra, en Registrar cobro elegí “A gastos extra”: quedan pagados (o en parte) sin contarse como ingreso.</p></div>
      <div className="adicAcciones">
        <button type="button" className="newButton" onClick={() => (mostrarCobro ? cerrarCobro() : setMostrarCobro(true))}>{mostrarCobro ? 'Cancelar' : '💵 Registrar cobro'}</button>
        <button type="button" className="editButton" onClick={onGenerarPdf}>📄 Presupuesto y estado de obra</button>
        {onInformePagos && <button type="button" className="editButton" onClick={onInformePagos}>🧾 Informe de pagos (PDF)</button>}
        <button type="button" className="editButton" disabled={cargando} onClick={() => setRevision((valor) => valor + 1)}>Actualizar</button>
      </div>
    </div>

    {mostrarCobro && (
      <form className="clienteForm adicForm" data-registrar onSubmit={guardarCobro}>
        {editandoCobro != null && <p className="cobroEditando">✏️ Corrigiendo un cobro ya registrado</p>}
        {/* Atajos: se completa el monto con lo que debe (igual se puede escribir otro). */}
        {cuenta && destinoCobro === 'obra' && editandoCobro == null && (cuenta.pendienteHoy > 0.5 || cuenta.saldoTotal > 0.5) && <div className="cobroRapido">
          <span>Cobro rápido</span>
          {cuenta.pendienteHoy > 0.5 && <button type="button" className={Math.abs(Number(cobroForm.monto) - cuenta.pendienteHoy) < 0.005 ? 'on' : ''} onClick={() => setCobroForm((f) => ({ ...f, monto: String(Math.round(cuenta.pendienteHoy * 100) / 100) }))}>
            <b>✓ Pagó lo de hoy</b><small>{dineroFicha(cuenta.pendienteHoy)}</small></button>}
          {cuenta.saldoTotal > cuenta.pendienteHoy + 0.5 && <button type="button" className={Math.abs(Number(cobroForm.monto) - cuenta.saldoTotal) < 0.005 ? 'on' : ''} onClick={() => setCobroForm((f) => ({ ...f, monto: String(Math.round(cuenta.saldoTotal * 100) / 100) }))}>
            <b>✓ Canceló todo el saldo</b><small>{dineroFicha(cuenta.saldoTotal)}</small></button>}
          <small className="cobroRapidoNota">Si pagó otra cifra, escribila en Monto.</small>
        </div>}
        <div className="formGrid">
          <label>Monto *<CampoNumero min="0.01" required value={cobroForm.monto} onChange={(e) => setCobroForm((f) => ({ ...f, monto: e.target.value }))} /></label>
          <label>Fecha *<input type="date" required value={cobroForm.fecha} onChange={(e) => setCobroForm((f) => ({ ...f, fecha: e.target.value }))} /></label>
          <label>Medio<select value={cobroForm.medio_pago} onChange={(e) => setCobroForm((f) => ({ ...f, medio_pago: e.target.value }))}><option value="transferencia">Transferencia</option><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="cheque">Cheque</option><option value="otro">Otro</option></select></label>
          <label>Referencia<input value={cobroForm.referencia} onChange={(e) => setCobroForm((f) => ({ ...f, referencia: e.target.value }))} /></label>
        </div>
        {extrasPend.length > 0 && editandoCobro == null && (
          <div className="cobroDestino">
            <span className="cobroDestinoTit">¿A qué lo aplicás?</span>
            <div className="cobroDestinoOps">
              <button type="button" className={destinoCobro === 'obra' ? 'activo' : ''} onClick={() => setDestinoCobro('obra')}><b>🏗️ Al trabajo</b><small>Los extras siguen pendientes</small></button>
              <button type="button" className={destinoCobro === 'extras' ? 'activo' : ''} onClick={() => { setDestinoCobro('extras'); if (!cobroForm.monto) setCobroForm((f) => ({ ...f, monto: String(extrasElegidos.reduce((t, g) => t + g.importe, 0)) })) }}><b>🧾 A gastos extra</b><small>{extrasPend.length} pendiente{extrasPend.length === 1 ? '' : 's'} · {dineroFicha(extrasPend.reduce((t, g) => t + g.importe, 0))}</small></button>
            </div>
            {destinoCobro === 'extras' && reparto && <>
              <div className="cobroExtras">
                {extrasPend.map((g) => {
                  const parte = reparto.partes.find((x) => x.gasto.id === g.id)
                  const sel = extrasSel.includes(g.id)
                  return (
                    <label key={g.id} className={`cobroExtra ${sel ? 'sel' : ''}`}>
                      <input type="checkbox" checked={sel} onChange={() => setExtrasSel((l) => (sel ? l.filter((x) => x !== g.id) : [...l, g.id]))} />
                      <span className="cobroExtraTxt"><b>{g.descripcion}</b><small>{fechaFicha(g.fecha)} · {dineroFicha(g.importe)}</small></span>
                      <span className="cobroExtraRes">{!sel ? <small>No se toca</small>
                        : !parte || parte.aplicado <= 0 ? <small className="pend">Sin monto · sigue pendiente</small>
                        : parte.queda <= 0.005 ? <b className="ok">✓ Queda pagado</b>
                        : <><b>{dineroFicha(parte.aplicado)}</b><small className="pend">Queda pendiente {dineroFicha(parte.queda)}</small></>}</span>
                    </label>
                  )
                })}
              </div>
              {reparto.sobrante > 0.005 && <p className="cobroSobrante">Sobran <b>{dineroFicha(reparto.sobrante)}</b>: se registran como cobro del trabajo.</p>}
              <p className="cobroNotaExtra">Los reintegros de gastos no cuentan como ingreso del negocio: solo dejan de figurar como gasto pendiente.</p>
            </>}
          </div>
        )}
        <div className="formActions"><button type="button" className="cancelButton" onClick={cerrarCobro}>Cancelar</button><button className="newButton" disabled={guardandoCobro}>{guardandoCobro ? 'Guardando...' : editandoCobro != null ? 'Guardar cambios' : destinoCobro === 'extras' && extrasElegidos.length ? 'Aplicar a gastos extra' : 'Guardar cobro'}</button></div>
      </form>
    )}

    {cargando && <p role="status">Cargando...</p>}
    {error && <p className="loginError" role="alert">{error}</p>}
    {cuenta && <CuentaObraResumen cuenta={cuenta} dinero={dineroFicha} lineaTiempo />}
    {!cargando && !error && <>
      {(formas?.medios.length || cobros.length > 0) && (
        <div className="cobroMedios">
          {formas && formas.medios.length > 0 && <p><span>Formas de pago acordadas</span><b>{textoMedios(formas)}</b>{formas.nota && <small>{formas.nota}</small>}</p>}
          {cobros.length > 0 && <div className="cobroMediosLista">
            <span>Cobrado por medio</span>
            {cobradoPorMedio(cobros).map((m) => <div key={m.medio}><span>{m.texto}</span><b>{dineroFicha(m.monto)}</b></div>)}
          </div>}
        </div>
      )}
      <h4>Cobros registrados</h4>
      {cobros.length === 0 ? <p className="adicVacio">Todavía no registraste ningún cobro de esta obra.</p> : (
        <div className="gestionTabla" style={{ maxWidth: '100%', overflowX: 'auto' }}><table>
          <thead><tr><th>Fecha</th><th>Medio</th><th>Referencia</th><th>Monto</th><th>Acción</th></tr></thead>
          <tbody>{cobros.map((c) => <tr key={c.id}>
            <td>{fechaFicha(c.fecha)}</td><td>{(c.medio_pago || '').replace('_', ' ')}</td><td>{c.referencia || '—'}</td><td><strong>{dineroFicha(c.monto)}</strong></td>
            <td><span className="cobroAcc"><button type="button" className="editButton" onClick={() => editarCobro(c)}>Editar</button><button type="button" className="adicNo" onClick={() => eliminarCobro(c.id)}>Eliminar</button></span></td>
          </tr>)}</tbody>
        </table></div>
      )}

      <h4 style={{ marginTop: '22px' }}>Movimientos registrados en Cambios y adicionales</h4>
      <p className="gestionAyuda" style={{ marginTop: 0 }}>Se cargan y editan en la pestaña Cambios y adicionales; acá solo se muestran.</p>
      {movimientos.length === 0 ? <p className="adicVacio">Todavía no hay cambios ni adicionales cargados en esta obra.</p> : (
        <div className="gestionTabla" style={{ maxWidth: '100%', overflowX: 'auto' }}><table>
          <thead><tr><th>Fecha</th><th>Tipo</th><th>Detalle</th><th>Importe</th><th>Estado</th></tr></thead>
          <tbody>{movimientos.map((m) => <tr key={m.id}>
            <td>{fechaFicha(m.fecha)}</td>
            <td>{TIPOS_ADIC[m.tipo] ?? m.tipo}</td>
            <td>{m.descripcion || m.motivo || 'Sin detalle'}</td>
            <td><strong>{dineroFicha(m.importe)}</strong></td>
            <td><span className={ESTADO_ADIC_CLASE[m.estado] ?? 'adicBadge pendiente'}>{ESTADO_ADIC_LABEL[m.estado] ?? m.estado}</span></td>
          </tr>)}</tbody>
        </table></div>
      )}
    </>}
  </section>
}

function AvisosTarjeta({ avisos }: { avisos: string[] }) {
  if (!avisos.length) return null
  return <div className="obraAvisos">{avisos.map((t) => <span key={t}>⚠ {t}</span>)}</div>
}

export default Obras
