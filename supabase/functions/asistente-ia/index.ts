// Supabase Edge Function: asistente-ia
// Asistente con Gemini (Google), que tiene uso gratuito. Pedidos:
//   · completar / titulos / descripciones -> textos de "Soluciones"
//   · presupuesto -> arma un presupuesto (ítems del catálogo, título, soluciones)
//                    a partir de lo que pide el cliente
//   · factura     -> lee la foto de una factura o ticket y devuelve la compra
//   · mercado     -> busca en internet precios actuales de productos en Argentina
//                    (con Claude si está el secret ANTHROPIC_API_KEY, porque la
//                    búsqueda de Gemini no tiene cupo gratis; si no, con Gemini)
//   · ordenar_catalogo -> propone categoría, nombre en presupuesto y descripción
//   · informe_obra -> mensaje de avance de obra para mandarle al cliente
//   · resumen_dia -> "qué mirar hoy" para Inicio, a partir de lo que manda la app
//
// Soluciones y presupuestos: administradores y contables. Factura: también
// encargados y auxiliares (los que cargan compras). Desplegar con "Verify JWT" apagado
// (la función controla sola quién la usa). La clave va en el secret
// GEMINI_API_KEY (Google AI Studio). Opcional: GEMINI_MODEL.
// Sin librerías: la base se consulta con fetch directo (PostgREST). Así la
// función arranca liviana y no se queda sin recursos en el plan gratis (error 546).
const URL_SB = Deno.env.get('SUPABASE_URL') ?? ''
const CLAVE_SB = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
type Resultado = { data: any; error: { message: string } | null; count: number | null } // deno-lint-ignore no-explicit-any
class Consulta implements PromiseLike<Resultado> {
  private params = new URLSearchParams()
  private unico = false
  private conteo = false
  private soloConteo = false
  constructor(private tabla: string) {}
  select(columnas: string, opciones?: { count?: 'exact'; head?: boolean }) {
    this.params.set('select', columnas.replace(/\s+/g, ''))
    if (opciones?.count) this.conteo = true
    if (opciones?.head) this.soloConteo = true
    return this
  }
  private filtro(col: string, op: string, valor: unknown) { this.params.append(col, `${op}.${valor}`); return this }
  eq(col: string, valor: unknown) { return this.filtro(col, 'eq', valor) }
  gte(col: string, valor: unknown) { return this.filtro(col, 'gte', valor) }
  in(col: string, valores: unknown[]) { return this.filtro(col, 'in', `(${valores.map((v) => (typeof v === 'string' ? `"${v}"` : v)).join(',')})`) }
  order(col: string, opciones?: { ascending?: boolean }) {
    const antes = this.params.get('order')
    const este = `${col}.${opciones?.ascending === false ? 'desc' : 'asc'}`
    this.params.set('order', antes ? `${antes},${este}` : este)
    return this
  }
  limit(n: number) { this.params.set('limit', String(n)); return this }
  maybeSingle() { this.unico = true; return this }
  private async correr(): Promise<Resultado> {
    try {
      const r = await traer(`${URL_SB}/rest/v1/${encodeURIComponent(this.tabla)}?${this.params}`, {
        method: this.soloConteo ? 'HEAD' : 'GET',
        headers: { apikey: CLAVE_SB, Authorization: `Bearer ${CLAVE_SB}`, ...(this.conteo ? { Prefer: 'count=exact' } : {}) },
      }, 15_000)
      const count = this.conteo ? Number((r.headers.get('content-range') ?? '').split('/')[1]) || 0 : null
      if (!r.ok) { const j = await r.json().catch(() => ({})) as { message?: string }; return { data: null, error: { message: j.message ?? `HTTP ${r.status}` }, count } }
      if (this.soloConteo) return { data: null, error: null, count }
      const filas = await r.json() as unknown[]
      return { data: this.unico ? (filas[0] ?? null) : filas, error: null, count }
    } catch (e) { return { data: null, error: { message: (e as Error).message }, count: null } }
  }
  then<A = Resultado, B = never>(ok?: ((v: Resultado) => A | PromiseLike<A>) | null, mal?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return this.correr().then(ok, mal)
  }
}
const db = { from: (tabla: string) => new Consulta(tabla) }

// Tiempo límite: Supabase corta la función a los 150 s (error 546). Cada pedido a
// la IA tiene su propio límite y todo el pedido termina antes de ese corte, así
// se responde con un error claro en vez de quedarse esperando.
let finPedido = Date.now() + 120_000
async function traer(url: string, init: RequestInit, ms: number): Promise<Response> {
  const queda = Math.min(ms, finPedido - Date.now() - 2_000)
  if (queda <= 1_000) throw new Error('tiempo|no hubo tiempo para pedirlo')
  try { return await fetch(url, { ...init, signal: AbortSignal.timeout(queda) }) }
  catch (e) { const n = (e as Error).name; if (n === 'TimeoutError' || n === 'AbortError') throw new Error(`tiempo|no respondió en ${Math.round(queda / 1000)} s`); throw e }
}
// Quién llama: se valida el token del usuario con Supabase Auth.
async function usuarioDe(token: string): Promise<{ id: string } | null> {
  if (!token) return null
  const r = await traer(`${URL_SB}/auth/v1/user`, { headers: { apikey: CLAVE_SB, Authorization: `Bearer ${token}` } }, 15_000).catch(() => null)
  if (!r?.ok) return null
  const u = await r.json().catch(() => null) as { id?: string } | null
  return u?.id ? { id: u.id } : null
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const responder = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const ESTILO = `Sos redactor comercial de MOVA Tecnología Smart, empresa de Mendoza (Argentina) que instala domótica, redes WiFi, cámaras, riego automático, electricidad y tecnología para hogares y empresas.
Escribís "soluciones" para los presupuestos (sección "Qué vas a disfrutar con este proyecto"):
- título: breve y claro, 2 a 5 palabras, sin marcas ni modelos.
- descripción: 2 a 4 oraciones (250 a 420 caracteres) con los beneficios para el cliente en su día a día: comodidad, seguridad, ahorro, control desde el celular, tranquilidad.
Estilo: español rioplatense con voseo ("controlá", "tenés"), cálido y concreto, sin exageraciones, sin emojis, sin precios, sin marcas, sin tecnicismos.
Siempre das 3 opciones distintas entre sí.`

const recorte = (s: unknown, n: number) => String(s ?? '').trim().slice(0, n)

type Parte = { text: string } | { inlineData: { mimeType: string; data: string } }

// Esquema de Gemini (tipos en mayúsculas) → JSON Schema estándar (para Claude).
function esquemaJson(e: unknown): unknown {
  if (Array.isArray(e)) return e.map(esquemaJson)
  if (!e || typeof e !== 'object') return e
  const salida: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(e as Record<string, unknown>)) salida[k] = k === 'type' && typeof v === 'string' ? v.toLowerCase() : esquemaJson(v)
  return salida
}

// Respaldo: si Gemini está caído o saturado, se le pide lo mismo a Claude
// (secret ANTHROPIC_API_KEY), forzando la respuesta con el mismo esquema.
async function claudeJson(clave: string, pedido: string | Parte[], esquema: unknown, sistema: string, temperatura: number): Promise<unknown> {
  const partes = typeof pedido === 'string' ? [{ text: pedido } as Parte] : pedido
  const contenido = partes.map((p) => 'text' in p
    ? { type: 'text', text: p.text }
    : p.inlineData.mimeType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.inlineData.data } }
      : { type: 'image', source: { type: 'base64', media_type: /^image\/(jpeg|png|webp|gif)$/.test(p.inlineData.mimeType) ? p.inlineData.mimeType : 'image/jpeg', data: p.inlineData.data } })
  const r = await traer('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': clave, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: Deno.env.get('CLAUDE_MODEL') || 'claude-haiku-4-5-20251001',
      max_tokens: 8000, temperature: Math.min(1, temperatura), system: sistema,
      messages: [{ role: 'user', content: contenido }],
      tools: [{ name: 'responder', description: 'Devolvé la respuesta con este formato.', input_schema: esquemaJson(esquema) }],
      tool_choice: { type: 'tool', name: 'responder' },
    }),
  }, 45_000)
  const cuerpo = await r.json().catch(() => ({})) as { error?: { message?: string }; content?: { type: string; input?: unknown }[] }
  if (!r.ok) throw new Error(`Claude ${r.status}: ${String(cuerpo.error?.message ?? '').slice(0, 200)}`)
  const uso = (cuerpo.content ?? []).find((b) => b.type === 'tool_use')
  if (!uso?.input) throw new Error('Claude: respuesta sin formato')
  return uso.input
}

async function gemini(clave: string, pedido: string | Parte[], esquema: unknown, sistema = ESTILO, temperatura = 0.9): Promise<unknown> {
  try {
    return await geminiSolo(clave, pedido, esquema, sistema, temperatura)
  } catch (e) {
    const msg = String((e as Error).message)
    const claveClaude = Deno.env.get('ANTHROPIC_API_KEY')
    // Una clave de Gemini mal cargada se avisa tal cual; si Google está saturado o sin cupo, responde Claude.
    if (!claveClaude || msg.startsWith('clave|')) throw e
    try { return await claudeJson(claveClaude, pedido, esquema, sistema, temperatura) }
    catch (e2) { throw new Error(`${msg} | Respaldo con ${(e2 as Error).message}`) }
  }
}

async function geminiSolo(clave: string, pedido: string | Parte[], esquema: unknown, sistema = ESTILO, temperatura = 0.9): Promise<unknown> {
  // Google retira modelos seguido: se prueba el del secret GEMINI_MODEL y después estos
  // (los "lite" suelen tener menos demanda cuando los otros están saturados).
  const modelos = Array.from(new Set([Deno.env.get('GEMINI_MODEL'), 'gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3-flash-preview', 'gemini-flash-lite-latest', 'gemini-3.8-flash-lite', 'gemini-2.5-flash'].filter(Boolean) as string[]))
  const errores: string[] = [], limites: string[] = []
  // Google no tiene más de 70 s en total (queda tiempo para el respaldo con Claude).
  const finGoogle = Date.now() + 70_000
  // Cada modelo tiene su propio cupo gratis: si uno se agotó, se prueba el siguiente.
  for (const modelo of modelos) for (let intento = 0; intento < 2; intento++) {
    if (Date.now() > finGoogle - 3_000) break
    let r: Response
    try {
      r = await traer(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': clave },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sistema }] },
          contents: [{ role: 'user', parts: typeof pedido === 'string' ? [{ text: pedido }] : pedido }],
          generationConfig: { temperature: temperatura, responseMimeType: 'application/json', responseSchema: esquema },
        }),
      }, Math.min(25_000, finGoogle - Date.now()))
    } catch (e) {
      const m = (e as Error).message
      errores.push(`${modelo}: ${m.startsWith('tiempo|') ? m.slice(7) : m.slice(0, 120)}`); break
    }
    const cuerpo = await r.json().catch(() => ({}))
    const mensaje = String((cuerpo as { error?: { message?: string } }).error?.message ?? '').slice(0, 300)
    // Saturado (503/500): se espera un momento y se reintenta una vez el mismo modelo.
    if ((r.status === 503 || r.status === 500) && intento === 0) { await new Promise((ok) => setTimeout(ok, 1500)); continue }
    if (r.status === 404 || (r.status === 400 && /no longer available|not found/i.test(mensaje))) { errores.push(`${modelo}: ${mensaje || 'no disponible'}`); break }
    if ((r.status === 400 || r.status === 403) && /API key|API_KEY|permission|PERMISSION/i.test(JSON.stringify(cuerpo))) throw new Error(`clave|${mensaje}`)
    if (r.status === 429) { limites.push(`${modelo}: ${mensaje}`); break }
    if (!r.ok) { errores.push(`${modelo}: ${r.status} ${mensaje}`); break }
    let texto = (cuerpo as { candidates?: { content?: { parts?: { text?: string }[] } }[] }).candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    texto = texto.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
    try { return JSON.parse(texto) } catch { errores.push(`${modelo}: respuesta sin formato`); break }
  }
  if (limites.length) throw new Error(`límite|${limites.join(' | ')}`)
  if (errores.length && errores.every((x) => /no respondió|no hubo tiempo/.test(x))) throw new Error(`tiempo|${errores.join(' | ')}`)
  throw new Error(errores.join(' | ') || 'sin respuesta')
}

type Fuente = { titulo: string; url: string }

// Igual que gemini(), pero buscando en Google antes de responder. Con la
// búsqueda no siempre se puede pedir JSON con esquema, así que se pide en el
// texto y se extrae. Devuelve también las páginas y búsquedas que usó.
async function geminiBuscar(clave: string, pedido: string, sistema: string): Promise<{ datos: unknown; fuentes: Fuente[]; busquedas: string[] }> {
  const modelos = Array.from(new Set([Deno.env.get('GEMINI_MODEL'), 'gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3-flash-preview', 'gemini-2.5-flash'].filter(Boolean) as string[]))
  const errores: string[] = [], limites: string[] = []
  // Cada modelo tiene su propio cupo gratis: si uno se agotó, se prueba el siguiente.
  for (const modelo of modelos) {
    const r = await traer(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': clave },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sistema }] },
        contents: [{ role: 'user', parts: [{ text: pedido }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.2 },
      }),
    }, 45_000)
    const cuerpo = await r.json().catch(() => ({})) as {
      error?: { message?: string }
      candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[]; webSearchQueries?: string[] } }[]
    }
    const mensaje = String(cuerpo.error?.message ?? '').slice(0, 300)
    if (r.status === 404) { errores.push(`${modelo}: ${mensaje || 'no disponible'}`); continue }
    if ((r.status === 400 || r.status === 403) && /API key|API_KEY|permission|PERMISSION/i.test(JSON.stringify(cuerpo))) throw new Error(`clave|${mensaje}`)
    if (r.status === 429) { limites.push(`${modelo}: ${mensaje}`); continue }
    if (!r.ok) { errores.push(`${modelo}: ${r.status} ${mensaje}`); continue }
    const c = cuerpo.candidates?.[0]
    const texto = c?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    const desde = texto.indexOf('{'), hasta = texto.lastIndexOf('}')
    let datos: unknown
    try { datos = JSON.parse(texto.slice(desde, hasta + 1)) } catch { errores.push(`${modelo}: respuesta sin formato`); continue }
    const fuentes = (c?.groundingMetadata?.groundingChunks ?? []).map((x) => ({ titulo: recorte(x.web?.title, 80), url: String(x.web?.uri ?? '') }))
      .filter((x) => /^https:\/\//.test(x.url))
    return { datos, fuentes, busquedas: (c?.groundingMetadata?.webSearchQueries ?? []).map((q) => recorte(q, 120)).filter(Boolean).slice(0, 8) }
  }
  if (limites.length) throw new Error(`límite|${limites.join(' | ')}`)
  if (errores.length && errores.every((x) => /no respondió|no hubo tiempo/.test(x))) throw new Error(`tiempo|${errores.join(' | ')}`)
  throw new Error(errores.join(' | ') || 'sin respuesta')
}

// Saca el JSON de una respuesta: tolera bloques ```json, texto alrededor y comas de más.
function extraerJSON(texto: string): unknown | null {
  const t = (texto ?? '').replace(/```(?:json)?/gi, '')
  const desde = t.indexOf('{'), hasta = t.lastIndexOf('}')
  if (desde < 0 || hasta <= desde) return null
  const trozo = t.slice(desde, hasta + 1)
  for (const intento of [trozo, trozo.replace(/,\s*([}\]])/g, '$1')]) {
    try { return JSON.parse(intento) } catch { /* se prueba el siguiente */ }
  }
  return null
}

// Búsqueda con Claude (API de Anthropic, se paga aparte del plan Pro). Solo se
// usa para comparar precios. Secret ANTHROPIC_API_KEY; opcional CLAUDE_MODEL.
async function claudeBuscar(clave: string, pedido: string, sistema: string, busquedasMax = 6): Promise<{ datos: unknown; fuentes: Fuente[]; busquedas: string[] }> {
  type Bloque = { type: string; text?: string; input?: { query?: string }; content?: { type?: string; url?: string; title?: string }[] }
  const mensajes: { role: string; content: string | Bloque[] }[] = [{ role: 'user', content: pedido }]
  const fuentes: Fuente[] = [], busquedas: string[] = []
  let textoFinal = '', textoTodo = ''
  const herramientas = [{ type: 'web_search_20250305', name: 'web_search', max_uses: busquedasMax, user_location: { type: 'approximate', country: 'AR', region: 'Mendoza', city: 'Mendoza', timezone: 'America/Argentina/Mendoza' } }]
  let ultimosBloques: Bloque[] = []
  for (let vuelta = 0; vuelta < 4; vuelta++) {
    const r = await traer('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': clave, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: Deno.env.get('CLAUDE_MODEL') || 'claude-haiku-4-5-20251001',
        max_tokens: 8000, system: sistema, messages: mensajes, tools: herramientas,
      }),
    }, 45_000)
    const cuerpo = await r.json().catch(() => ({})) as { error?: { message?: string }; content?: Bloque[]; stop_reason?: string }
    const mensaje = String(cuerpo.error?.message ?? '').slice(0, 300)
    if (r.status === 401 || r.status === 403) throw new Error(`claude|Claude rechazó la clave (ANTHROPIC_API_KEY): ${mensaje}`)
    if (/credit balance/i.test(mensaje)) throw new Error('claude|No queda saldo en la cuenta de Claude. Cargá crédito en console.anthropic.com → Billing.')
    if (r.status === 429 || r.status === 529) throw new Error(`claude|Claude está con mucha demanda o llegaste al límite por minuto. Probá en un minuto. (${mensaje})`)
    if (!r.ok) throw new Error(`claude|Claude respondió ${r.status}: ${mensaje}`)
    const bloques = cuerpo.content ?? []
    for (const b of bloques) {
      if (b.type === 'server_tool_use' && b.input?.query) busquedas.push(recorte(b.input.query, 120))
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
        for (const x of b.content) if (x.url && /^https:\/\//.test(x.url)) fuentes.push({ titulo: recorte(x.title, 80) || new URL(x.url).hostname, url: x.url })
      }
    }
    // El JSON está en el texto que viene después de la última búsqueda.
    const ultima = bloques.map((b) => b.type).lastIndexOf('web_search_tool_result')
    textoFinal = bloques.slice(ultima + 1).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    textoTodo = bloques.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
    ultimosBloques = bloques
    if (cuerpo.stop_reason !== 'pause_turn') break
    mensajes.push({ role: 'assistant', content: bloques })
  }
  let datos = extraerJSON(textoFinal) ?? extraerJSON(textoTodo)
  if (datos == null) {
    // A veces responde con texto o se corta: se le pide una vez más SOLO el JSON
    // con lo que ya encontró (sin volver a buscar).
    try {
      const r = await traer('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': clave, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: Deno.env.get('CLAUDE_MODEL') || 'claude-haiku-4-5-20251001',
          max_tokens: 8000, system: sistema, tools: herramientas, tool_choice: { type: 'none' },
          messages: [...mensajes, ...(ultimosBloques.length ? [{ role: 'assistant', content: ultimosBloques }] : []),
            { role: 'user', content: 'Con lo que ya encontraste, respondé AHORA solo con el JSON pedido (sin texto antes ni después, sin buscar más). Si de algún renglón no encontraste nada, dejá sus ofertas vacías.' }],
        }),
      }, 30_000)
      const cuerpo = await r.json().catch(() => ({})) as { content?: Bloque[] }
      datos = extraerJSON((cuerpo.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join(''))
    } catch (e) { if (String((e as Error).message).startsWith('tiempo|')) throw e }
  }
  if (datos == null) throw new Error('claude|Claude no devolvió el resultado en el formato esperado. Probá de nuevo.')
  return { datos, fuentes, busquedas: Array.from(new Set(busquedas)).slice(0, 8) }
}

const SISTEMA_MERCADO = `Sos analista de precios de MOVA Tecnología Smart (Mendoza, Argentina), que vende e instala domótica, WiFi, cámaras, alarmas, riego y electricidad.
Para cada producto de la lista buscá en Google el precio de venta actual en Argentina: Mercado Libre, tiendas de electrónica y tecnología, distribuidores y la tienda oficial de la marca.
Reglas:
- Buscá el mismo producto (misma marca y modelo). Si no aparece, usá uno equivalente y marcá equivalente = true.
- precio: precio final al público por UNA unidad, con IVA incluido, en pesos argentinos, sin separador de miles. Si un pack trae varias unidades, dividí. Si la publicación está en dólares, poné el número en dólares y moneda "USD".
- Ignorá usados, reacondicionados, repuestos, valores de cuotas y precios viejos.
- Hasta 6 ofertas por producto, de tiendas distintas cuando se pueda.
- url: el link exacto de la publicación que encontraste; vacío si no lo tenés. No inventes links ni precios.
- comentario: una frase útil (por ejemplo "en Mercado Libre varía mucho según el vendedor" o "no lo encontré, comparé con un modelo parecido").
- Los renglones marcados SERVICIO son mano de obra o instalación: buscá cuánto cobran instaladores, electricistas o empresas en Mendoza (o en Argentina si no hay) por ese trabajo, en guías de precios, tarifarios publicados, Mercado Libre servicios o sitios de profesionales. precio = lo que se cobra por UNA unidad del trabajo (por punto, por equipo, por metro o por el trabajo completo, según el renglón); en tienda poné el sitio y en titulo qué incluye.
Respondé SOLO con este JSON, sin texto antes ni después:
{"productos":[{"n":1,"buscado":"lo que buscaste","ofertas":[{"tienda":"","titulo":"","precio":0,"moneda":"ARS","url":"","equivalente":false}],"comentario":""}]}`

const SISTEMA_CATALOGO = `Ordenás el catálogo de MOVA Tecnología Smart (Mendoza, Argentina): domótica, redes WiFi, cámaras, alarmas, riego automático, electricidad, iluminación y servicios de instalación.
Para cada producto o servicio devolvé:
- categoria: una categoría corta y clara (1 a 3 palabras), por ejemplo "WiFi y redes", "Domótica Zigbee", "Cámaras", "Alarmas", "Iluminación", "Riego", "Electricidad", "Accesorios", "Mano de obra". Usá pocas categorías en total (idealmente 6 a 12) y siempre escritas igual; reutilizá las CATEGORÍAS YA USADAS cuando correspondan.
- nombre_presupuesto: cómo lo ve el cliente en el presupuesto: genérico, sin marca ni modelo ni código, claro y profesional, 2 a 6 palabras (por ejemplo "Router mesh WiFi 6", "Cámara exterior IP 4 MP", "Interruptor inteligente 2 vías", "Instalación y configuración").
- descripcion: una frase corta (máximo 160 caracteres) de qué es y para qué sirve, para uso interno. Sin precios.
Español rioplatense, sin emojis.`

const SISTEMA_NOMBRE_CLIENTE = `Escribís cómo ve el cliente un producto o servicio en los presupuestos de MOVA Tecnología Smart (Mendoza, Argentina): domótica, WiFi, cámaras, alarmas, riego, electricidad e instalación.
- Corto y representativo: 2 a 5 palabras que digan qué es y para qué sirve.
- Sin marca, sin modelo, sin código, sin cantidades de pack ni detalles técnicos finos (nada de "AX3000", "X50", "3-Pack", "2 MP", "Zigbee 3.0"). Se puede decir la tecnología general si ayuda (por ejemplo "WiFi 6", "inteligente", "exterior").
- Ejemplos: "Sistema WiFi mesh", "Cámara de seguridad exterior", "Interruptor inteligente", "Kit de riego automático", "Instalación y configuración".
- Las 3 opciones distintas entre sí, en español rioplatense, con mayúscula inicial y sin punto final ni emojis.`

const SISTEMA_DESCRIPCION_WEB = `Escribís la descripción de un producto para la tienda online de MOVA Tecnología Smart (www.movaelectronica.com.ar, Mendoza, Argentina): domótica, WiFi, cámaras, alarmas, riego y electricidad.
- Para el cliente final: clara, vendedora pero honesta, en español rioplatense (vos).
- Estructura: 1 párrafo corto que diga qué es y para qué sirve; después una línea en blanco y 4 a 7 características principales, cada una en su renglón empezando con "• "; al final, en otro párrafo, una línea sobre compatibilidad o qué incluye si se sabe, y que MOVA también lo instala.
- Solo datos que se deduzcan del nombre, marca, modelo o descripción dados, o que sean conocidos de ese modelo. No inventes medidas, garantías, precios ni stock. Si un dato no es seguro, no lo pongas.
- Texto plano: sin HTML, sin markdown (nada de ** ni #), sin emojis, sin el precio.`

const SISTEMA_INFORME = `Escribís, para MOVA Tecnología Smart (Mendoza, Argentina), el mensaje de WhatsApp con el avance de una obra para mandarle al cliente.
- Español rioplatense con voseo, claro y profesional. Saludo con el primer nombre del cliente.
- Contá lo que se hizo en el período (según los AVANCES), en qué porcentaje está la obra y qué sigue.
- Si hay adicionales o cambios aprobados o pendientes de aprobación, mencionalos en una línea.
- Formato de WhatsApp: párrafos cortos, se pueden usar viñetas con "•" y *negrita* con asteriscos. Entre 400 y 1200 caracteres. Sin montos de dinero salvo que se pida.
- No inventes trabajos que no figuren en los datos. Si no hay avances en el período, decilo con naturalidad y contá cómo sigue.
- Cerrá ofreciendo responder dudas, firmado con el nombre de la empresa.`

const SISTEMA_RESUMEN_DIA = `Sos el asistente del dueño de MOVA Tecnología Smart (Mendoza, Argentina). Te pasan los datos de hoy de su app de gestión.
Elegí lo MÁS importante para hoy: entre 3 y 5 puntos, ordenados por urgencia (primero lo que pierde plata o tiene horario hoy).
- texto: una oración corta y concreta, en español rioplatense con voseo, con nombres y montos cuando ayuden ("Cobrale a Pérez el saldo de $350.000: la obra ya terminó").
- icono: un emoji que lo represente.
- ir: a qué pantalla lleva, uno de: agenda, obras, presupuestos, cobranzas, personal, gastos, ninguno.
- saludo: una frase breve de arranque según el día ("Lunes tranquilo: 2 cosas para cobrar y una visita").
No inventes datos que no estén en la lista. Si no hay nada urgente, decilo y sugerí algo útil (seguir presupuestos, cargar gastos).`

const SISTEMA_PRESUPUESTO = `Sos el asistente comercial de MOVA Tecnología Smart (Mendoza, Argentina): domótica, redes WiFi, cámaras, alarmas, riego automático, electricidad y tecnología para hogares y empresas.
Te pasan lo que pide un cliente y el CATÁLOGO de la empresa (id | nombre | categoría | tipo | unidad | precio). Armá un presupuesto:
- items: usá productos y servicios del catálogo (catalogo_id = su id) con cantidades razonables para lo pedido. Incluí la mano de obra / instalación si está en el catálogo. Solo si algo necesario no está en el catálogo, agregalo con catalogo_id 0, una descripción clara para el cliente (sin marcas) y tipo producto o servicio.
- No inventes ids: catalogo_id tiene que ser un id del catálogo o 0.
- titulo: breve, por ejemplo "Domótica y WiFi integral".
- descripcion: 1 a 3 oraciones para el cliente, en español rioplatense con voseo, sin precios ni marcas.
- soluciones: ids de las SOLUCIONES de la lista que correspondan a lo pedido (pueden ser ninguna).
- notas: supuestos importantes para que el instalador revise (por ejemplo "calculé 3 nodos por 200 m²"). Corto.
- Precios: NO hace falta que pongas precios, la app usa los del catálogo. Solo si el pedido dice un precio para algo (por ejemplo "las cámaras a 90000"), ponelo en precio_unitario de ese ítem; si no, precio_unitario = 0.
- Cliente y obra: si el pedido nombra al cliente (por ejemplo "para Sergio Baigoria") o la obra (por ejemplo "en la finca de Junín"), buscalos en la lista de CLIENTES y OBRAS y devolvé cliente_id y obra_id (la obra tiene que ser de ese cliente). Si nombra un cliente u obra que no está en la lista, dejá el id en 0 y escribí el nombre en cliente_texto u obra_texto. Si no nombra ninguno, todo en 0 y vacío.
- Imagen: si viene una imagen, leela con atención. En un plano o croquis contá ambientes, metros y aberturas para calcular cantidades (por ejemplo nodos WiFi según superficie y paredes, cámaras en accesos y perímetro, puntos de luz y módulos por ambiente). En una foto del lugar, fijate qué se ve (tablero, techo, jardín). Si es un pedido escrito a mano, transcribilo. Explicá en notas lo que viste y los supuestos ("vi 3 dormitorios y living de ~40 m²").
- Descuentos: si el pedido pide un descuento para un ítem o tipo de ítem (por ejemplo "20% en la mano de obra"), ponelo en descuento_pct de esos ítems. Si pide un descuento general sobre todo el presupuesto (por ejemplo "aplicá un 15% de descuento"), ponelo en descuento_general_pct y dejá descuento_pct en 0. Si no se pide descuento, todo en 0.`

const SISTEMA_RELEVAMIENTO = `Ordenás lo que anota o dicta el instalador de MOVA Tecnología Smart (Mendoza, Argentina) en la visita a un cliente: dispositivos eléctricos y de domótica por ambiente.
Te pasan el TEXTO (escrito o dictado, con errores de tipeo o de dictado) y el CATÁLOGO de productos (id | nombre | nombre para el cliente | categoría | precio).
Para cada dispositivo que se menciona devolvé un ítem:
- ambiente: dónde va (Cocina, Terraza, Habitación principal, Galería, Cochera, Frente, Entrada, Baño, Escalera, Jacuzzi…). Con mayúscula inicial. Si no se dice, el último ambiente nombrado; si no hay ninguno, "General".
- cantidad: cuántos (por defecto 1). "3 canales" es UN equipo de 3 canales, no 3 equipos.
- tipo: dimmer | tecla | onoff | lampara | otro.
- canales: canales, puntos o vías del equipo (0 si no se dice).
- detalle: lo que el cliente pidió en pocas palabras, conservando lo importante (color, terminación, marca, "+ dimmer", "para led 220v").
- revisar: true si dice "ver", "a confirmar", "chequear" o hay dudas.
- smart: true si dice smart, wifi o inteligente.
- catalogo_id: el id del producto del CATÁLOGO que mejor corresponde a ese dispositivo, teniendo en cuenta tipo, cantidad de canales o vías, color, terminación (soft touch, vidrio, etc.) y si es smart. Si ninguno corresponde razonablemente, 0. No inventes ids.
No agregues dispositivos que no se mencionan.`

const SISTEMA_DICTADO = `Sos el asistente del dueño de MOVA Tecnología Smart (Mendoza, Argentina): domótica, WiFi, cámaras, alarmas, riego y electricidad. Él dicta (o escribe) algo rápido, con errores de dictado, y vos decidís a dónde va y sacás los datos.
Te pasan HOY (fecha y día de la semana), el TEXTO, las OBRAS (id | cliente · trabajo), el PERSONAL (id | nombre) y el CATÁLOGO (id | nombre | nombre para el cliente | precio).
- destino:
  · recordatorio: algo para hacer en un día u hora ("mañana a las 9 llamar a…", "el jueves visita a…").
  · pendObra: algo que falta o hay que hacer en una obra, sin fecha ("en lo de Claudia falta el disyuntor").
  · modObra: agregar, quitar o cambiar ítems de una obra (un extra que se cobra): "agregar dos tomas en el quincho".
  · pago: le pagó (o hay que anotar un pago) a alguien del personal: "le pagué 100 mil a Sebastián".
  · compra: materiales para comprar: "comprar 3 cajas de fichas".
  · nota: cualquier otra cosa.
- titulo: lo que hay que hacer, corto y claro (3 a 10 palabras), sin repetir la fecha.
- obra_id: el id de la OBRA de la que se habla (por nombre del cliente o del trabajo). 0 si no se nombra ninguna.
- fecha (AAAA-MM-DD) y hora (HH:MM, 24 h): solo si se dicen; calculalas desde HOY ("mañana", "el jueves", "a las 3 de la tarde" = 15:00). Si no, vacío.
- personal_id y monto: para un pago (monto en pesos, "100 mil" = 100000). Si no, 0.
- items: para modObra (cada ítem que se agrega, con cantidad; precio del CATÁLOGO si corresponde, si no 0; catalogo_id o 0; cantidad negativa si se quita) y para compra (cada material con su cantidad, precio 0). Para el resto, lista vacía.
- resumen: una frase corta de lo que entendiste.
No inventes ids ni datos que no se dicen.`

const SISTEMA_INFORME_FOTOS = `Redactás, para MOVA Tecnología Smart (Mendoza, Argentina: domótica, WiFi, cámaras, alarmas, riego y electricidad), un INFORME DE AVANCE de obra con fotos que se le entrega al cliente en PDF.
Te pasan los datos de la obra, una introducción escrita por el instalador (puede estar vacía o desprolija) y, por cada foto, lo que el instalador anotó (con errores de tipeo o de dictado).
- titulo: corto y claro (por ejemplo "Informe de avance · Instalación eléctrica").
- introduccion: 2 a 4 oraciones para el cliente: qué se hizo en este período y en qué etapa está la obra. Usá los datos que te pasan; no inventes trabajos.
- fotos: para CADA foto (mismo número n), un texto de 1 a 3 oraciones, prolijo y profesional, que explique qué se ve y qué se hizo, basado SOLO en lo que anotó el instalador. Si la nota de una foto está vacía, escribí una frase breve y genérica a partir del contexto ("Avance de la instalación en la zona indicada.") sin inventar detalles.
- cierre: próximos pasos o una frase de cierre amable (1 a 3 oraciones). Si no hay información de próximos pasos, un cierre breve agradeciendo la confianza.
Español rioplatense neutro y profesional (usá "usted" o forma impersonal), sin emojis, sin marcas comerciales salvo que el instalador las nombre, sin precios.`

const SISTEMA_MEJORAR_DESCRIPCION = `Corregís la descripción de un ítem de presupuesto u obra de MOVA Tecnología Smart (Mendoza, Argentina: domótica, WiFi, cámaras, alarmas, riego y electricidad). La lee el cliente.
Te pasan el TEXTO tal como lo escribió o dictó el instalador (con errores de tipeo, sin mayúsculas, abreviado) y si es producto o servicio.
Devolvé 3 versiones en "opciones", de la más fiel a la más pulida:
1) Corregida: mismo contenido, solo ortografía, mayúsculas, acentos y puntuación.
2) Clara: redactada prolija y profesional, fácil de entender para el cliente.
3) Breve: lo esencial en pocas palabras.
Reglas: no inventes datos, medidas, cantidades, marcas ni lugares que no estén en el texto; conservá los que sí están. Sin precios, sin emojis, sin comillas. Si el texto tiene un salto de línea, la primera línea es el título y lo que sigue es el detalle: respetá ese formato.`

const SISTEMA_BENEFICIOS = `Escribís, para MOVA Tecnología Smart (Mendoza, Argentina: domótica, WiFi, cámaras, alarmas, riego y electricidad), la sección "Lo que ganás con este trabajo" del presupuesto que recibe el cliente.
Te pasan el nombre de la obra, la descripción de qué se va a hacer y los ítems del presupuesto.
Devolvé de 3 a 4 beneficios en "opciones", cada uno con:
- titulo: 2 a 5 palabras, concreto (por ejemplo "WiFi en todo el salón", "Una sola red, sin cortes").
- texto: una frase de hasta 25 palabras que diga qué gana el cliente en su día a día o en su negocio.
Reglas: solo beneficios que salgan de lo que se va a hacer; no inventes marcas, medidas, garantías, plazos ni precios. Español rioplatense con voseo, cálido y profesional, sin emojis ni comillas, sin repetir la misma idea.`

const SISTEMA_RECOMENDACIONES = `Escribís, para MOVA Tecnología Smart (Mendoza, Argentina), la sección "Formas de uso y recomendaciones" que se le entrega al cliente junto con su presupuesto u obra terminada.
- Basate SOLO en los productos y servicios del presupuesto: cómo se usan en el día a día (apps, escenas, control por voz, horarios), cuidados y mantenimiento, qué hacer ante un corte de luz o de internet, y consejos para aprovecharlos.
- Entre 4 y 8 recomendaciones, cada una una oración clara y concreta (máximo 220 caracteres), en español rioplatense con voseo, tono profesional y cercano.
- No menciones precios ni inventes equipos que no estén en el presupuesto. Sin emojis ni viñetas: solo el texto de cada recomendación.
- Si te pasan un texto actual, mejoralo manteniendo lo que sirva; si te pasan un pedido, respetalo.`

const SISTEMA_RESUMEN_DOCUMENTO = `Escribís, para MOVA Tecnología Smart (Mendoza, Argentina: domótica, WiFi, cámaras, alarmas, riego y electricidad), el texto de UNA sección de un presupuesto que se le entrega al cliente en versión resumida (sin el detalle ítem por ítem).
- texto: 2 a 4 oraciones (máximo 650 caracteres) en español rioplatense con voseo, tono profesional, moderno y cercano. Contá qué se va a usar o hacer y qué le permite al cliente en el día a día (beneficios concretos: comodidad, control desde el celular o por voz, escenas, seguridad, ahorro). En Mano de obra o Servicios, contá qué trabajos incluye y cómo se entrega (instalado, probado, configurado).
- incluye: lista corta (máximo 8) de lo que incluye, cada elemento de pocas palabras, agrupando lo parecido (ej.: "13 teclas smart táctiles", "Central de control", "Configuración de la app y escenas").
- Si CANTIDADES es "sí", mencioná las cantidades sumando las parecidas; si es "no", no pongas números de unidades.
- Si MARCA es "no", NO menciones marcas, modelos, protocolos ni códigos (nada de Tuya, Zigbee, Sonoff, Hikvision, etc.): usá nombres genéricos y claros. Si es "sí", podés mencionarlos.
- Nunca menciones precios. No inventes equipos ni trabajos que no estén en la lista. Sin emojis.
- Si te pasan un texto actual, mejoralo manteniendo lo que sirva; si te pasan un pedido, respetalo.`

const SISTEMA_ANALISIS_MERCADO = `Sos asesor comercial de MOVA Tecnología Smart (Mendoza, Argentina): domótica, WiFi, cámaras, alarmas, riego y electricidad.
Te paso un presupuesto completo: cada renglón con lo que cobra MOVA por unidad, su costo (si lo hay) y los precios del mercado encontrados en internet (mínimo, típico y máximo).
Analizá cómo está posicionado el presupuesto en el mercado y respondé:
- nivel: "competitivo" (en línea con el mercado), "caro", "barato" o "mixto" (unos caros y otros baratos).
- veredicto: una frase corta y clara con la conclusión (por ejemplo "Estás 8% arriba del mercado, razonable por incluir instalación y garantía").
- resumen: 2 a 4 oraciones con el panorama general: cuánto da el total comparado con el mercado, qué parte pesa más y si el margen es sano.
- fuertes: 1 a 4 puntos a favor (qué está bien de precio o qué valor agregado justifica el precio: instalación, garantía, configuración, servicio local).
- riesgos: 0 a 4 puntos donde el cliente podría encontrar más barato o comparar, con el renglón y cuánto.
- recomendaciones: 2 a 5 acciones concretas (por ejemplo "bajá el router a $X para quedar en el precio típico", "podés subir la mano de obra un 10%", "mostrá en el presupuesto que incluye configuración"). Si sugerís un precio, que sea un monto concreto.
Tené en cuenta que el precio del mercado de productos suele ser solo el equipo, sin instalación; y que en los servicios los precios publicados son orientativos. Si un renglón no tiene datos del mercado, no lo juzgues: mencionalo solo si pesa mucho en el total.
Español rioplatense con voseo, claro y directo, sin emojis. No inventes precios del mercado que no estén en los datos.`

// Lectura de planos eléctricos (o de arquitectura) para contar puntos de la instalación.
const SISTEMA_PLANO = `Sos un técnico electricista matriculado de Argentina que lee planos para presupuestar.
Tu tarea: contar, ambiente por ambiente, los elementos de la instalación eléctrica:
- bocas: bocas de luz (centros y apliques en techo o pared; en los planos suelen ser un círculo con una cruz o X, o un círculo relleno).
- tomas: tomacorrientes (semicírculo o círculo con líneas, a veces "TC", "T", "TUG", "TUE"; uno doble cuenta como 1 boca de toma).
- llaves: llaves de luz / puntos de comando (suelen ser "S", "L", un punto con una línea en diagonal, "punto y toma"). Contá los puntos de comando, no los módulos.
- registros: registros o cajas de paso/derivación (cuadrados, "CP", "R", "CD").
Reglas:
- Si el plano trae una leyenda o tabla de referencias (simbología), usala primero.
- Agrupá por ambiente con el nombre que figura en el plano (Cocina, Living, Dormitorio 1, Baño, etc.). Si no hay nombres, usá "Ambiente 1", "Ambiente 2"...
- Contá solo lo que ves dibujado. No inventes. Si algo es dudoso, contalo y aclaralo en notas.
- Si el plano es solo de arquitectura (no tiene la instalación dibujada), estimá lo mínimo según la reglamentación AEA 90364 para cada ambiente (grado de electrificación medio), poné estimado=true y explicá el criterio en notas.
- confianza: "alta" si los símbolos se leen claros, "media" si hay partes dudosas, "baja" si la imagen es borrosa o incompleta.
- notas: breve, en español rioplatense, qué viste y los supuestos (escala, símbolos raros, partes ilegibles).`

const SISTEMA_FACTURA = `Leés fotos de facturas, tickets y remitos de proveedores argentinos (materiales eléctricos, redes, domótica, ferretería).
Devolvé los datos tal cual figuran:
- proveedor: razón social o nombre del comercio.
- fecha: en formato AAAA-MM-DD (en Argentina las fechas se escriben día/mes/año).
- numero: número de factura o ticket (por ejemplo "0003-00012345"), vacío si no hay.
- items: cada renglón con descripcion, cantidad, unidad (unidad, metro, rollo, caja, etc.) y precio_unitario FINAL por unidad (con IVA incluido si la factura lo discrimina, para que la suma dé el total pagado).
- total: el total a pagar.
Números sin separador de miles y con punto decimal. Si algo no se lee, dejalo vacío o en 0; no inventes.`

// Esquema en el formato de Gemini (los tipos van en mayúsculas).
const lista = (props: Record<string, unknown>) => ({
  type: 'OBJECT', properties: { opciones: { type: 'ARRAY', items: { type: 'OBJECT', properties: props, required: Object.keys(props) } } }, required: ['opciones'],
})

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return responder({ error: 'Método no permitido' }, 405)
  finPedido = Date.now() + 120_000

  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const quien = await usuarioDe(token)
  if (!quien) return responder({ error: 'No autorizado' }, 401)
  const { data: perfil } = await db.from('profiles').select('rol, activo').eq('id', quien.id).maybeSingle()
  const cuerpo = await req.json().catch(() => ({})) as Record<string, unknown>
  const { accion, idea, titulo, descripcion, existentes } = cuerpo
  const roles = accion === 'factura' ? ['admin', 'contable', 'encargado', 'auxiliar'] : accion === 'informe_obra' || accion === 'recomendaciones' || accion === 'relevamiento' || accion === 'resumen_documento' || accion === 'plano' || accion === 'dictado' || accion === 'informe_fotos' || accion === 'mejorar_descripcion' || accion === 'beneficios' ? ['admin', 'contable', 'encargado'] : ['admin', 'contable']
  if (!perfil || !roles.includes(perfil.rol) || perfil.activo === false) return responder({ error: 'No tenés permiso para usar el asistente.' }, 403)

  const clave = Deno.env.get('GEMINI_API_KEY')
  if (!clave) return responder({ error: 'Falta el secret GEMINI_API_KEY en Supabase.' }, 400)

  const ya = (Array.isArray(existentes) ? existentes : []).map((x) => recorte(x, 80)).filter(Boolean).slice(0, 40)
  const evitar = ya.length ? `\nNo repitas estas soluciones que ya existen: ${ya.join(' · ')}` : ''
  const t = recorte(titulo, 120), d = recorte(descripcion, 1500), i = recorte(idea, 600)

  try {
    if (accion === 'completar') {
      if (!i && !t && !d) return responder({ error: 'Escribí una idea.' }, 400)
      const r = await gemini(clave, `Creá una solución a partir de esta idea: "${i || t || d}".${evitar}`, lista({ titulo: { type: 'STRING' }, descripcion: { type: 'STRING' } })) as { opciones?: { titulo: string; descripcion: string }[] }
      return responder({ opciones: (r.opciones ?? []).filter((o) => o.titulo && o.descripcion).slice(0, 3) })
    }
    if (accion === 'titulos') {
      if (!t && !d && !i) return responder({ error: 'Escribí algo en la descripción o una idea.' }, 400)
      const r = await gemini(clave, `Proponé 3 títulos para esta solución.\nTítulo actual: "${t}"\nDescripción: "${d || i}"${evitar}`, lista({ titulo: { type: 'STRING' } })) as { opciones?: { titulo: string }[] }
      return responder({ opciones: (r.opciones ?? []).map((o) => o.titulo).filter(Boolean).slice(0, 3) })
    }
    if (accion === 'descripciones') {
      if (!t && !d && !i) return responder({ error: 'Escribí el título o una idea.' }, 400)
      const r = await gemini(clave, d
        ? `Mejorá esta descripción manteniendo la idea, en 3 versiones.\nTítulo: "${t}"\nDescripción actual: "${d}"`
        : `Escribí 3 descripciones para la solución "${t || i}".`, lista({ descripcion: { type: 'STRING' } })) as { opciones?: { descripcion: string }[] }
      return responder({ opciones: (r.opciones ?? []).map((o) => o.descripcion).filter(Boolean).slice(0, 3) })
    }
    if (accion === 'presupuesto') {
      const pedido = recorte(cuerpo.pedido, 2000)
      // Opcional: foto de un plano, croquis, el lugar o un pedido escrito a mano.
      const imagen = String(cuerpo.imagen ?? '')
      const mime = String(cuerpo.mime ?? 'image/jpeg')
      if (imagen && (imagen.length > 8_000_000 || !/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime))) return responder({ error: 'La foto no es válida o es muy pesada.' }, 400)
      if (!pedido && !imagen) return responder({ error: 'Contá qué necesita el cliente o subí una foto.' }, 400)
      const [rCat, rSol, rCli, rObr] = await Promise.all([
        db.from('productos_servicios').select('id, nombre, categoria, tipo, unidad, precio_venta').eq('activo', true).order('nombre').limit(600),
        db.from('soluciones').select('id, titulo').eq('activo', true).limit(60),
        db.from('Clientes').select('id, nombre, apellido, localidad').limit(1500),
        db.from('obras').select('id, nombre_obra, cliente_id, localidad').limit(2000),
      ])
      const clientes = (rCli.data ?? []) as { id: number; nombre: string; apellido: string | null; localidad: string | null }[]
      const obras = (rObr.data ?? []) as { id: number; nombre_obra: string; cliente_id: number; localidad: string | null }[]
      const catalogo = (rCat.data ?? []) as { id: number; nombre: string; categoria: string | null; tipo: string; unidad: string; precio_venta: number }[]
      const soluciones = (rSol.data ?? []) as { id: number; titulo: string }[]
      const texto = `${imagen ? 'Te paso además una IMAGEN (plano, croquis, foto del lugar o pedido escrito): usala para armar el presupuesto.\n\n' : ''}PEDIDO DEL CLIENTE:\n${pedido || '(solo la imagen)'}\n\nCATÁLOGO:\n${catalogo.map((p) => `${p.id} | ${p.nombre} | ${p.categoria ?? ''} | ${p.tipo} | ${p.unidad} | ${Number(p.precio_venta) || 0}`).join('\n') || '(vacío)'}\n\nSOLUCIONES:\n${soluciones.map((x) => `${x.id} | ${x.titulo}`).join('\n') || '(ninguna)'}\n\nCLIENTES (id | nombre | localidad):\n${clientes.map((c) => `${c.id} | ${c.nombre} ${c.apellido ?? ''} | ${c.localidad ?? ''}`).join('\n') || '(ninguno)'}\n\nOBRAS (id | nombre | id del cliente | localidad):\n${obras.map((o) => `${o.id} | ${o.nombre_obra} | ${o.cliente_id} | ${o.localidad ?? ''}`).join('\n') || '(ninguna)'}`
      const esquema = {
        type: 'OBJECT',
        properties: {
          titulo: { type: 'STRING' }, descripcion: { type: 'STRING' }, notas: { type: 'STRING' }, descuento_general_pct: { type: 'NUMBER' },
          cliente_id: { type: 'INTEGER' }, obra_id: { type: 'INTEGER' }, cliente_texto: { type: 'STRING' }, obra_texto: { type: 'STRING' },
          soluciones: { type: 'ARRAY', items: { type: 'INTEGER' } },
          items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { catalogo_id: { type: 'INTEGER' }, descripcion: { type: 'STRING' }, cantidad: { type: 'NUMBER' }, tipo: { type: 'STRING', enum: ['producto', 'servicio'] }, precio_unitario: { type: 'NUMBER' }, descuento_pct: { type: 'NUMBER' } }, required: ['catalogo_id', 'descripcion', 'cantidad', 'tipo', 'precio_unitario', 'descuento_pct'] } },
        },
        required: ['titulo', 'descripcion', 'items', 'soluciones', 'notas', 'cliente_id', 'obra_id'],
      }
      const r = await gemini(clave, imagen ? [{ inlineData: { mimeType: mime, data: imagen } }, { text: texto }] : texto, esquema, SISTEMA_PRESUPUESTO, 0.4) as { titulo?: string; descripcion?: string; notas?: string; descuento_general_pct?: number; cliente_id?: number; obra_id?: number; cliente_texto?: string; obra_texto?: string; soluciones?: number[]; items?: { catalogo_id: number; descripcion: string; cantidad: number; tipo: string; precio_unitario?: number; descuento_pct?: number }[] }
      const ids = new Set(catalogo.map((p) => p.id))
      const precioDe = new Map(catalogo.map((p) => [p.id, Number(p.precio_venta) || 0]))
      const pct = (x: unknown) => Math.min(100, Math.max(0, Number(x) || 0))
      const idsSol = new Set(soluciones.map((x) => x.id))
      return responder({
        titulo: recorte(r.titulo, 120), descripcion: recorte(r.descripcion, 800), notas: recorte(r.notas, 600),
        descuento_general_pct: pct(r.descuento_general_pct),
        ...(() => {
          // Solo ids que existen; la obra tiene que ser del cliente elegido.
          const cli = clientes.find((c) => c.id === Number(r.cliente_id))
          let obra = obras.find((o) => o.id === Number(r.obra_id))
          if (obra && cli && obra.cliente_id !== cli.id) obra = undefined
          const clienteFinal = cli ?? (obra ? clientes.find((c) => c.id === obra!.cliente_id) : undefined)
          return {
            cliente_id: clienteFinal?.id ?? null, obra_id: obra?.id ?? null,
            cliente_texto: clienteFinal ? '' : recorte(r.cliente_texto, 80), obra_texto: obra ? '' : recorte(r.obra_texto, 80),
          }
        })(),
        soluciones: (r.soluciones ?? []).filter((id) => idsSol.has(id)),
        items: (r.items ?? []).slice(0, 40).map((it) => ({
          catalogo_id: ids.has(Number(it.catalogo_id)) ? Number(it.catalogo_id) : null,
          descripcion: recorte(it.descripcion, 200), cantidad: Math.max(0.01, Number(it.cantidad) || 1),
          tipo: it.tipo === 'producto' ? 'producto' : 'servicio',
          // Precio que dijo el pedido (si dijo uno); si no, el de la lista.
          precio_pedido: Math.max(0, Number(it.precio_unitario) || 0),
          precio_catalogo: ids.has(Number(it.catalogo_id)) ? precioDe.get(Number(it.catalogo_id)) ?? 0 : 0,
          descuento_pct: pct(it.descuento_pct),
        })).filter((it) => it.catalogo_id || it.descripcion),
      })
    }
    if (accion === 'plano') {
      const imagen = String(cuerpo.imagen ?? '')
      const mime = String(cuerpo.mime ?? 'image/jpeg')
      if (!imagen || imagen.length > 8_000_000 || !/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) return responder({ error: 'El plano no es válido o es muy pesado (máximo ~6 MB).' }, 400)
      const esquema = {
        type: 'OBJECT',
        properties: {
          estimado: { type: 'BOOLEAN' },
          confianza: { type: 'STRING', enum: ['alta', 'media', 'baja'] },
          notas: { type: 'STRING' },
          ambientes: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
            nombre: { type: 'STRING' }, bocas: { type: 'NUMBER' }, tomas: { type: 'NUMBER' }, llaves: { type: 'NUMBER' }, registros: { type: 'NUMBER' },
          }, required: ['nombre', 'bocas', 'tomas', 'llaves', 'registros'] } },
        },
        required: ['estimado', 'confianza', 'notas', 'ambientes'],
      }
      const r = await gemini(clave, [{ inlineData: { mimeType: mime, data: imagen } }, { text: 'Leé este plano y contá por ambiente las bocas de luz, tomacorrientes, llaves de luz y registros (cajas de paso).' }], esquema, SISTEMA_PLANO, 0.1) as { estimado?: boolean; confianza?: string; notas?: string; ambientes?: { nombre: string; bocas: number; tomas: number; llaves: number; registros: number }[] }
      const n = (x: unknown) => Math.max(0, Math.min(500, Math.round(Number(x) || 0)))
      return responder({
        estimado: !!r.estimado, confianza: ['alta', 'media', 'baja'].includes(String(r.confianza)) ? r.confianza : 'media', notas: recorte(r.notas, 800),
        ambientes: (r.ambientes ?? []).slice(0, 60).map((x) => ({ nombre: recorte(x.nombre, 60) || 'Ambiente', bocas: n(x.bocas), tomas: n(x.tomas), llaves: n(x.llaves), registros: n(x.registros) })),
      })
    }

    if (accion === 'factura') {
      const imagen = String(cuerpo.imagen ?? '')
      const mime = String(cuerpo.mime ?? 'image/jpeg')
      if (!imagen || imagen.length > 8_000_000 || !/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) return responder({ error: 'La foto no es válida o es muy pesada.' }, 400)
      const esquema = {
        type: 'OBJECT',
        properties: {
          proveedor: { type: 'STRING' }, fecha: { type: 'STRING' }, numero: { type: 'STRING' }, total: { type: 'NUMBER' },
          items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { descripcion: { type: 'STRING' }, cantidad: { type: 'NUMBER' }, unidad: { type: 'STRING' }, precio_unitario: { type: 'NUMBER' } }, required: ['descripcion', 'cantidad', 'precio_unitario'] } },
        },
        required: ['proveedor', 'fecha', 'items', 'total'],
      }
      const r = await gemini(clave, [{ inlineData: { mimeType: mime, data: imagen } }, { text: 'Leé esta factura o ticket y devolvé los datos.' }], esquema, SISTEMA_FACTURA, 0.1) as { proveedor?: string; fecha?: string; numero?: string; total?: number; items?: { descripcion: string; cantidad: number; unidad?: string; precio_unitario: number }[] }
      const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(r.fecha ?? '')) ? String(r.fecha) : ''
      return responder({
        proveedor: recorte(r.proveedor, 120), fecha, numero: recorte(r.numero, 40), total: Number(r.total) || 0,
        items: (r.items ?? []).slice(0, 60).map((it) => ({ descripcion: recorte(it.descripcion, 160), cantidad: Number(it.cantidad) || 1, unidad: recorte(it.unidad, 20) || 'unidad', precio_unitario: Math.max(0, Number(it.precio_unitario) || 0) })).filter((it) => it.descripcion),
      })
    }
    if (accion === 'mercado') {
      // productos: [{ id?, descripcion? }] — con id se usan los datos del catálogo.
      const pedidos = (Array.isArray(cuerpo.productos) ? cuerpo.productos : []).slice(0, 10) as { id?: number; descripcion?: string; servicio?: boolean }[]
      const cotizacion = Number(cuerpo.cotizacion) || 0
      if (!pedidos.length) return responder({ error: 'No hay productos para comparar.' }, 400)
      const ids = pedidos.map((x) => Number(x.id)).filter(Boolean)
      const { data: cat } = ids.length
        ? await db.from('productos_servicios').select('id, nombre, codigo, categoria, proveedor').in('id', ids)
        : { data: [] }
      const porId = new Map(((cat ?? []) as { id: number; nombre: string; codigo: string | null; categoria: string | null; proveedor: string | null }[]).map((p) => [p.id, p]))
      const renglones = pedidos.map((x, k) => {
        const p = porId.get(Number(x.id))
        if (x.servicio) return `${k + 1}. SERVICIO: ${p ? p.nombre : recorte(x.descripcion, 160)}`
        return p
          ? `${k + 1}. ${p.nombre}${p.codigo ? ` (código ${p.codigo})` : ''}${p.proveedor ? ` · marca/proveedor: ${p.proveedor}` : ''}${p.categoria ? ` · ${p.categoria}` : ''}`
          : `${k + 1}. ${recorte(x.descripcion, 160)}`
      })
      const claveClaude = Deno.env.get('ANTHROPIC_API_KEY')
      const textoPedido = `Buscá el precio de mercado actual en Argentina de estos productos y servicios:\n${renglones.join('\n')}`
      let respuesta: Awaited<ReturnType<typeof geminiBuscar>>
      if (claveClaude) respuesta = await claudeBuscar(claveClaude, textoPedido, SISTEMA_MERCADO, Math.min(6, pedidos.length + 2))
      else {
        try { respuesta = await geminiBuscar(clave, textoPedido, SISTEMA_MERCADO) } catch (e) {
          if (String((e as Error).message).startsWith('límite|')) throw new Error('claude|La búsqueda en Google de Gemini no tiene cupo gratis en tu cuenta. Para comparar precios hay que cargar el secret ANTHROPIC_API_KEY (Claude) en Supabase.')
          throw e
        }
      }
      const { datos, fuentes, busquedas } = respuesta
      const lista = ((datos as { productos?: unknown[] })?.productos ?? []) as { n?: number; buscado?: string; comentario?: string; ofertas?: { tienda?: string; titulo?: string; precio?: number; moneda?: string; url?: string; equivalente?: boolean }[] }[]
      // Solo se muestran links de páginas que la búsqueda realmente visitó.
      // Gemini da el dominio en el título (y un link de redirección); Claude da el link real.
      const dominios = new Set([
        ...fuentes.map((f) => f.titulo.toLowerCase().replace(/^www\./, '')).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
        ...fuentes.map((f) => { try { return new URL(f.url).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' } }).filter((d) => d && !d.endsWith('vertexaisearch.cloud.google.com')),
      ])
      const linkValido = (u: unknown) => {
        try {
          const url = new URL(String(u ?? ''))
          const host = url.hostname.toLowerCase().replace(/^www\./, '')
          return url.protocol === 'https:' && [...dominios].some((d) => host === d || host.endsWith(`.${d}`) || d.endsWith(`.${host}`)) ? url.toString() : ''
        } catch { return '' }
      }
      const resultados = pedidos.map((_, k) => {
        const r = lista.find((x) => Number(x.n) === k + 1) ?? lista[k]
        let ofertas = (r?.ofertas ?? []).map((o) => {
          const usd = String(o.moneda ?? '').toUpperCase() === 'USD'
          const precio = Number(o.precio) || 0
          return { tienda: recorte(o.tienda, 60), titulo: recorte(o.titulo, 140), precio: usd ? (cotizacion > 0 ? Math.round(precio * cotizacion) : 0) : Math.round(precio), en_dolares: usd, url: linkValido(o.url), equivalente: o.equivalente === true }
        }).filter((o) => o.precio > 0).slice(0, 8)
        // Se descartan precios absurdos (muy lejos de la mediana).
        const orden = ofertas.map((o) => o.precio).sort((a, b) => a - b)
        const med = orden.length ? orden[Math.floor(orden.length / 2)] : 0
        if (orden.length >= 3) ofertas = ofertas.filter((o) => o.precio >= med / 3 && o.precio <= med * 3)
        const precios = ofertas.map((o) => o.precio).sort((a, b) => a - b)
        return {
          buscado: recorte(r?.buscado, 160), comentario: recorte(r?.comentario, 300), ofertas,
          minimo: precios[0] ?? 0, maximo: precios[precios.length - 1] ?? 0,
          promedio: precios.length ? Math.round(precios.reduce((a, b) => a + b, 0) / precios.length) : 0,
          mediana: precios.length ? precios[Math.floor(precios.length / 2)] : 0,
        }
      })
      return responder({ resultados, fuentes: fuentes.slice(0, 12), busquedas })
    }
    if (accion === 'nombre_cliente') {
      // Nombre del producto para el presupuesto: corto, genérico, sin marca ni modelo.
      const nombre = recorte(cuerpo.nombre, 200)
      if (!nombre) return responder({ error: 'Escribí primero el nombre del producto.' }, 400)
      const tipoProd = cuerpo.tipo === 'servicio' ? 'servicio' : 'producto'
      const r = await gemini(clave, `Proponé 3 nombres para que el cliente vea este ${tipoProd} en el presupuesto.\nNombre técnico: "${nombre}"`, lista({ nombre: { type: 'STRING' } }), SISTEMA_NOMBRE_CLIENTE, 0.4) as { opciones?: { nombre: string }[] }
      return responder({ opciones: (r.opciones ?? []).map((o) => recorte(o.nombre, 60)).filter(Boolean).slice(0, 3) })
    }
    if (accion === 'descripcion_web') {
      // Descripción del producto para la tienda web (Productos en página).
      const nombre = recorte(cuerpo.nombre, 200)
      if (!nombre) return responder({ error: 'Falta el nombre del producto.' }, 400)
      const datos = [
        `Nombre en la web: ${nombre}`,
        cuerpo.nombre_catalogo ? `Nombre en el catálogo: ${recorte(cuerpo.nombre_catalogo, 200)}` : '',
        cuerpo.marca ? `Marca o proveedor: ${recorte(cuerpo.marca, 80)}` : '',
        cuerpo.codigo ? `Código/SKU: ${recorte(cuerpo.codigo, 60)}` : '',
        cuerpo.categoria ? `Categoría: ${recorte(cuerpo.categoria, 80)}` : '',
        cuerpo.actual ? `Descripción actual (mejorala, conservando los datos correctos):\n${recorte(cuerpo.actual, 3000)}` : '',
        cuerpo.notas ? `Detalle interno del producto (usalo solo como información):\n${recorte(cuerpo.notas, 1500)}` : '',
      ].filter(Boolean).join('\n')
      const r = await gemini(clave, `Escribí la descripción para la tienda web de este producto.\n${datos}`, { type: 'OBJECT', properties: { descripcion: { type: 'STRING' } }, required: ['descripcion'] }, SISTEMA_DESCRIPCION_WEB, 0.5) as { descripcion?: string }
      const descripcion = recorte(r.descripcion, 4000).replace(/\*\*/g, '')
      if (!descripcion) return responder({ error: 'La IA no escribió la descripción. Probá de nuevo.' }, 502)
      return responder({ descripcion })
    }
    if (accion === 'ordenar_catalogo') {
      const ids = (Array.isArray(cuerpo.ids) ? cuerpo.ids : []).map(Number).filter(Boolean).slice(0, 40)
      if (!ids.length) return responder({ error: 'No hay productos para ordenar.' }, 400)
      const { data } = await db.from('productos_servicios').select('id, tipo, nombre, codigo, categoria, proveedor, descripcion').in('id', ids)
      const productos = (data ?? []) as { id: number; tipo: string; nombre: string; codigo: string | null; categoria: string | null; proveedor: string | null; descripcion: string | null }[]
      const usadas = (Array.isArray(cuerpo.categorias) ? cuerpo.categorias : []).map((x) => recorte(x, 40)).filter(Boolean).slice(0, 40)
      const texto = `CATEGORÍAS YA USADAS: ${usadas.join(' · ') || '(ninguna)'}\n\nPRODUCTOS (id | tipo | nombre | marca/proveedor | categoría actual | descripción actual):\n${productos.map((p) => `${p.id} | ${p.tipo} | ${p.nombre}${p.codigo ? ` (${p.codigo})` : ''} | ${p.proveedor ?? ''} | ${p.categoria ?? ''} | ${recorte(p.descripcion, 160)}`).join('\n')}`
      const esquema = { type: 'OBJECT', properties: { productos: { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'INTEGER' }, categoria: { type: 'STRING' }, nombre_presupuesto: { type: 'STRING' }, descripcion: { type: 'STRING' } }, required: ['id', 'categoria', 'nombre_presupuesto', 'descripcion'] } } }, required: ['productos'] }
      const r = await gemini(clave, texto, esquema, SISTEMA_CATALOGO, 0.3) as { productos?: { id: number; categoria: string; nombre_presupuesto: string; descripcion: string }[] }
      const validos = new Set(productos.map((p) => p.id))
      return responder({
        productos: (r.productos ?? []).filter((p) => validos.has(Number(p.id))).map((p) => ({
          id: Number(p.id), categoria: recorte(p.categoria, 40), nombre_presupuesto: recorte(p.nombre_presupuesto, 80), descripcion: recorte(p.descripcion, 200),
        })),
      })
    }
    if (accion === 'informe_obra') {
      const obraId = Number(cuerpo.obra_id)
      const dias = Math.min(365, Math.max(1, Number(cuerpo.dias) || 7))
      const tono = cuerpo.tono === 'formal' ? 'formal' : 'cercano'
      const { data: obra } = await db.from('obras').select('id, nombre_obra, cliente_id, direccion, localidad, estado, porcentaje_avance, fecha_fin_estimada').eq('id', obraId).maybeSingle()
      if (!obra) return responder({ error: 'No encontré la obra.' }, 404)
      const desde = new Date(Date.now() - dias * 86400000).toISOString().slice(0, 10)
      const [rCli, rAv, rAd, rImg, rConf] = await Promise.all([
        db.from('Clientes').select('nombre, apellido, telefono').eq('id', obra.cliente_id).maybeSingle(),
        db.from('obra_avances').select('fecha, titulo, descripcion, estado, porcentaje').eq('obra_id', obraId).order('fecha', { ascending: true }).limit(200),
        db.from('adicionales').select('fecha, tipo, descripcion, estado').eq('obra_id', obraId).gte('fecha', desde).limit(50),
        db.from('obra_imagenes').select('id', { count: 'exact', head: true }).eq('obra_id', obraId).gte('created_at', desde),
        db.from('configuracion').select('valor').eq('clave', 'empresa').maybeSingle(),
      ])
      const avances = (rAv.data ?? []) as { fecha: string; titulo: string; descripcion: string | null; estado: string | null; porcentaje: number | null }[]
      const recientes = avances.filter((a) => a.fecha >= desde)
      const anteriores = avances.filter((a) => a.fecha < desde).slice(-3)
      const empresa = recorte((rConf.data?.valor as { nombre?: string } | null)?.nombre, 80) || 'MOVA Tecnología Smart'
      const cli = rCli.data as { nombre: string; apellido: string | null; telefono: string | null } | null
      const linea = (a: typeof avances[number]) => `- ${a.fecha} · ${a.titulo}${a.descripcion ? `: ${recorte(a.descripcion, 400)}` : ''}${a.porcentaje != null ? ` (${a.porcentaje}%)` : ''}`
      const texto = `EMPRESA: ${empresa}\nCLIENTE: ${cli ? `${cli.nombre} ${cli.apellido ?? ''}` : ''}\nOBRA: ${obra.nombre_obra}${obra.localidad ? ` (${obra.localidad})` : ''}\nESTADO: ${obra.estado ?? 'en_proceso'} · AVANCE TOTAL: ${Number(obra.porcentaje_avance) || 0}%${obra.fecha_fin_estimada ? ` · fin estimado ${obra.fecha_fin_estimada}` : ''}\nPERÍODO: últimos ${dias} días (desde ${desde})\nTONO: ${tono}\n\nAVANCES DEL PERÍODO:\n${recientes.map(linea).join('\n') || '(ninguno)'}\n\nAVANCES ANTERIORES (contexto):\n${anteriores.map(linea).join('\n') || '(ninguno)'}\n\nADICIONALES Y CAMBIOS DEL PERÍODO:\n${((rAd.data ?? []) as { fecha: string; tipo: string; descripcion: string; estado: string }[]).map((a) => `- ${a.fecha} · ${a.tipo}: ${recorte(a.descripcion, 200)} (${a.estado})`).join('\n') || '(ninguno)'}\n\nFOTOS CARGADAS EN EL PERÍODO: ${rImg.count ?? 0}`
      const r = await gemini(clave, texto, { type: 'OBJECT', properties: { mensaje: { type: 'STRING' } }, required: ['mensaje'] }, SISTEMA_INFORME, 0.6) as { mensaje?: string }
      return responder({ mensaje: recorte(r.mensaje, 3000), telefono: cli?.telefono ?? null, avances_periodo: recientes.length, fotos_periodo: rImg.count ?? 0 })
    }
    if (accion === 'analisis_mercado') {
      const renglones = (Array.isArray(cuerpo.items) ? cuerpo.items : []).slice(0, 40) as { nombre?: string; tipo?: string; cantidad?: number; precio?: number; costo?: number; minimo?: number; mediana?: number; maximo?: number; ofertas?: number }[]
      if (!renglones.length) return responder({ error: 'No hay ítems para analizar.' }, 400)
      const $ = (n: unknown) => `$${Math.round(Number(n) || 0).toLocaleString('es-AR')}`
      const lineas = renglones.map((r, k) => `${k + 1}. ${recorte(r.nombre, 140)} [${r.tipo === 'servicio' || r.tipo === 'mano_obra' ? 'servicio' : 'producto'}] · cantidad ${Number(r.cantidad) || 1} · MOVA cobra ${$(r.precio)} c/u${Number(r.costo) > 0 ? ` (costo ${$(r.costo)})` : ''} · mercado: ${Number(r.mediana) > 0 ? `mínimo ${$(r.minimo)}, típico ${$(r.mediana)}, máximo ${$(r.maximo)} (${Number(r.ofertas) || 0} precios)` : 'sin datos'}`)
      const texto = `PRESUPUESTO: ${t || 'Presupuesto'}\nTOTAL QUE COBRA MOVA: ${$(cuerpo.total)}\nCOMPARABLE CON EL MERCADO: MOVA ${$(cuerpo.tuyo)} vs mercado ${$(cuerpo.mercado)}\n\nRENGLONES:\n${lineas.join('\n')}`
      const lista = { type: 'ARRAY', items: { type: 'STRING' } }
      const r = await gemini(clave, texto, { type: 'OBJECT', properties: { nivel: { type: 'STRING', enum: ['competitivo', 'caro', 'barato', 'mixto'] }, veredicto: { type: 'STRING' }, resumen: { type: 'STRING' }, fuertes: lista, riesgos: lista, recomendaciones: lista }, required: ['nivel', 'veredicto', 'resumen', 'fuertes', 'riesgos', 'recomendaciones'] }, SISTEMA_ANALISIS_MERCADO, 0.4) as { nivel?: string; veredicto?: string; resumen?: string; fuertes?: string[]; riesgos?: string[]; recomendaciones?: string[] }
      const limpiar = (l?: string[]) => (l ?? []).map((x) => recorte(x, 300)).filter(Boolean).slice(0, 5)
      return responder({ nivel: r.nivel ?? 'mixto', veredicto: recorte(r.veredicto, 200), resumen: recorte(r.resumen, 900), fuertes: limpiar(r.fuertes), riesgos: limpiar(r.riesgos), recomendaciones: limpiar(r.recomendaciones) })
    }
    if (accion === 'recomendaciones') {
      const items = (Array.isArray(cuerpo.items) ? cuerpo.items : []).map((x) => recorte(x, 200)).filter(Boolean).slice(0, 60)
      if (!items.length && !t) return responder({ error: 'El presupuesto no tiene ítems para basarse.' }, 400)
      const actual = recorte(cuerpo.actual, 3000), pedido = recorte(cuerpo.pedido, 400)
      const texto = `PRESUPUESTO: ${t}\n${d ? `DESCRIPCIÓN: ${d}\n` : ''}\nÍTEMS:\n${items.map((x) => `- ${x}`).join('\n')}${actual ? `\n\nTEXTO ACTUAL:\n${actual}` : ''}${pedido ? `\n\nPEDIDO: ${pedido}` : ''}`
      const r = await gemini(clave, texto, { type: 'OBJECT', properties: { recomendaciones: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['recomendaciones'] }, SISTEMA_RECOMENDACIONES, 0.6) as { recomendaciones?: string[] }
      return responder({ recomendaciones: (r.recomendaciones ?? []).map((x) => recorte(String(x).replace(/^[\s•\-*·]+/, ''), 260)).filter(Boolean).slice(0, 10) })
    }
    if (accion === 'resumen_documento') {
      // Texto de una sección del presupuesto resumido (Materiales, Mano de obra…).
      const items = (Array.isArray(cuerpo.items) ? cuerpo.items : []).map((x) => recorte(x, 200)).filter(Boolean).slice(0, 80)
      if (!items.length) return responder({ error: 'Esta parte no tiene ítems.' }, 400)
      const actual = recorte(cuerpo.actual, 1500), pedido = recorte(cuerpo.pedido, 400)
      const texto = `PRESUPUESTO: ${t}\nSECCIÓN: ${recorte(cuerpo.seccion, 80)}${cuerpo.parte ? `\nPARTE: ${recorte(cuerpo.parte, 80)}` : ''}\nCANTIDADES: ${cuerpo.cantidades === false ? 'no' : 'sí'}\nMARCA: ${cuerpo.marca === true ? 'sí' : 'no'}\n\nÍTEMS (cantidad × descripción):\n${items.map((x) => `- ${x}`).join('\n')}${actual ? `\n\nTEXTO ACTUAL:\n${actual}` : ''}${pedido ? `\n\nPEDIDO: ${pedido}` : ''}`
      const r = await gemini(clave, texto, { type: 'OBJECT', properties: { texto: { type: 'STRING' }, incluye: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['texto', 'incluye'] }, SISTEMA_RESUMEN_DOCUMENTO, 0.6) as { texto?: string; incluye?: string[] }
      return responder({ texto: recorte(r.texto, 900), incluye: (r.incluye ?? []).map((x) => recorte(String(x).replace(/^[\s•\-*·]+/, ''), 60)).filter(Boolean).slice(0, 10) })
    }
    if (accion === 'relevamiento') {
      // Ordena lo dictado en la visita y lo relaciona con los productos del catálogo.
      const texto = recorte(cuerpo.texto, 4000)
      if (!texto) return responder({ error: 'Escribí o dictá lo que relevaste.' }, 400)
      const ambiente = recorte(cuerpo.ambiente, 60) || 'General'
      const rCat = await db.from('productos_servicios').select('*').eq('activo', true).order('nombre').limit(800)
      const catalogo = ((rCat.data ?? []) as { id: number; nombre: string; nombre_presupuesto?: string | null; categoria?: string | null; tipo: string; precio_venta: number }[]).filter((p) => p.tipo !== 'servicio')
      const pedido = `AMBIENTE POR DEFECTO: ${ambiente}\n\nTEXTO:\n${texto}\n\nCATÁLOGO:\n${catalogo.map((p) => `${p.id} | ${p.nombre} | ${p.nombre_presupuesto ?? ''} | ${p.categoria ?? ''} | ${Number(p.precio_venta) || 0}`).join('\n') || '(vacío)'}`
      const esquema = {
        type: 'OBJECT',
        properties: { items: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
          ambiente: { type: 'STRING' }, cantidad: { type: 'NUMBER' }, tipo: { type: 'STRING', enum: ['dimmer', 'tecla', 'onoff', 'lampara', 'otro'] },
          canales: { type: 'INTEGER' }, detalle: { type: 'STRING' }, revisar: { type: 'BOOLEAN' }, smart: { type: 'BOOLEAN' }, catalogo_id: { type: 'INTEGER' },
        }, required: ['ambiente', 'cantidad', 'tipo', 'canales', 'detalle', 'revisar', 'smart', 'catalogo_id'] } } },
        required: ['items'],
      }
      const r = await gemini(clave, pedido, esquema, SISTEMA_RELEVAMIENTO, 0.2) as { items?: { ambiente: string; cantidad: number; tipo: string; canales: number; detalle: string; revisar: boolean; smart: boolean; catalogo_id: number }[] }
      const ids = new Set(catalogo.map((p) => p.id))
      const tipos = ['dimmer', 'tecla', 'onoff', 'lampara', 'otro']
      return responder({
        items: (r.items ?? []).slice(0, 80).map((it) => ({
          ambiente: recorte(it.ambiente, 60) || ambiente,
          cantidad: Math.max(1, Math.round(Number(it.cantidad) || 1)),
          tipo: tipos.includes(it.tipo) ? it.tipo : 'otro',
          canales: Number(it.canales) > 0 ? Math.round(Number(it.canales)) : null,
          detalle: recorte(it.detalle, 200), revisar: !!it.revisar, smart: !!it.smart,
          catalogo_id: ids.has(Number(it.catalogo_id)) ? Number(it.catalogo_id) : null,
        })),
      })
    }
    if (accion === 'dictado') {
      // Dictado rápido de "Para hacer": a dónde va y los datos para cargarlo.
      const texto = recorte(cuerpo.texto, 1500)
      if (!texto) return responder({ error: 'Dictá o escribí algo.' }, 400)
      const obras = (Array.isArray(cuerpo.obras) ? cuerpo.obras : []).slice(0, 200) as { id: number; etiqueta: string }[]
      const personas = (Array.isArray(cuerpo.personas) ? cuerpo.personas : []).slice(0, 200) as { id: number; nombre: string }[]
      const rCat = await db.from('productos_servicios').select('id,nombre,nombre_presupuesto,precio_venta,activo').eq('activo', true).order('nombre').limit(800)
      const catalogo = (rCat.data ?? []) as { id: number; nombre: string; nombre_presupuesto?: string | null; precio_venta: number }[]
      const pedido = `HOY: ${recorte(cuerpo.hoy, 60)}\n\nTEXTO:\n${texto}\n\nOBRAS:\n${obras.map((o) => `${Number(o.id)} | ${recorte(o.etiqueta, 140)}`).join('\n') || '(ninguna)'}\n\nPERSONAL:\n${personas.map((p) => `${Number(p.id)} | ${recorte(p.nombre, 80)}`).join('\n') || '(nadie)'}\n\nCATÁLOGO:\n${catalogo.map((p) => `${p.id} | ${p.nombre} | ${p.nombre_presupuesto ?? ''} | ${Number(p.precio_venta) || 0}`).join('\n') || '(vacío)'}`
      const esquema = { type: 'OBJECT', properties: {
        destino: { type: 'STRING', enum: ['recordatorio', 'pendObra', 'modObra', 'pago', 'compra', 'nota'] },
        titulo: { type: 'STRING' }, obra_id: { type: 'INTEGER' }, fecha: { type: 'STRING' }, hora: { type: 'STRING' },
        personal_id: { type: 'INTEGER' }, monto: { type: 'NUMBER' }, resumen: { type: 'STRING' },
        items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { descripcion: { type: 'STRING' }, cantidad: { type: 'NUMBER' }, precio: { type: 'NUMBER' }, catalogo_id: { type: 'INTEGER' } }, required: ['descripcion', 'cantidad', 'precio', 'catalogo_id'] } },
      }, required: ['destino', 'titulo', 'obra_id', 'fecha', 'hora', 'personal_id', 'monto', 'items', 'resumen'] }
      const r = await gemini(clave, pedido, esquema, SISTEMA_DICTADO, 0.2) as { destino?: string; titulo?: string; obra_id?: number; fecha?: string; hora?: string; personal_id?: number; monto?: number; resumen?: string; items?: { descripcion: string; cantidad: number; precio: number; catalogo_id: number }[] }
      const idsObra = new Set(obras.map((o) => Number(o.id)))
      const idsPers = new Set(personas.map((p) => Number(p.id)))
      const idsCat = new Map(catalogo.map((p) => [p.id, p]))
      const destinos = ['recordatorio', 'pendObra', 'modObra', 'pago', 'compra', 'nota']
      return responder({
        destino: destinos.includes(r.destino ?? '') ? r.destino : 'nota',
        titulo: recorte(r.titulo, 160) || recorte(texto, 160),
        obra_id: idsObra.has(Number(r.obra_id)) ? Number(r.obra_id) : null,
        fecha: /^\d{4}-\d{2}-\d{2}$/.test(r.fecha ?? '') ? r.fecha : null,
        hora: /^\d{1,2}:\d{2}$/.test(r.hora ?? '') ? (r.hora as string).padStart(5, '0') : null,
        personal_id: idsPers.has(Number(r.personal_id)) ? Number(r.personal_id) : null,
        monto: Number(r.monto) > 0 ? Math.round(Number(r.monto) * 100) / 100 : 0,
        resumen: recorte(r.resumen, 240),
        items: (r.items ?? []).slice(0, 30).map((it) => {
          const cat = idsCat.get(Number(it.catalogo_id))
          return { descripcion: recorte(it.descripcion, 160) || (cat?.nombre_presupuesto || cat?.nombre || ''), cantidad: Number(it.cantidad) || 1, precio: Number(it.precio) > 0 ? Number(it.precio) : cat ? Number(cat.precio_venta) || 0 : 0, catalogo_id: cat ? cat.id : null }
        }).filter((it) => it.descripcion),
      })
    }
    if (accion === 'mejorar_descripcion') {
      const texto = recorte(cuerpo.texto, 1200)
      if (!texto) return responder({ error: 'Escribí primero la descripción.' }, 400)
      const r = await gemini(clave, `TIPO: ${cuerpo.tipo === 'servicio' ? 'servicio' : 'producto'}${cuerpo.contexto ? `\nCONTEXTO: ${recorte(cuerpo.contexto, 200)}` : ''}\n\nTEXTO:\n${texto}`, lista({ texto: { type: 'STRING' } }), SISTEMA_MEJORAR_DESCRIPCION, 0.3) as { opciones?: { texto: string }[] }
      return responder({ opciones: (r.opciones ?? []).map((o) => recorte(o.texto, 1200)).filter(Boolean).slice(0, 3) })
    }
    if (accion === 'beneficios') {
      const desc = recorte(cuerpo.descripcion, 1500)
      const tit = recorte(cuerpo.titulo, 160)
      const its = (Array.isArray(cuerpo.items) ? cuerpo.items : []).slice(0, 30).map((x) => recorte(x, 160)).filter(Boolean)
      if (!desc && !its.length) return responder({ error: 'Escribí primero qué se va a hacer.' }, 400)
      const r = await gemini(clave, `OBRA: ${tit || '-'}\nQUÉ SE VA A HACER: ${desc || '-'}\nÍTEMS:\n${its.map((x) => `- ${x}`).join('\n') || '-'}`, lista({ titulo: { type: 'STRING' }, texto: { type: 'STRING' } }), SISTEMA_BENEFICIOS, 0.5) as { opciones?: { titulo: string; texto: string }[] }
      return responder({ beneficios: (r.opciones ?? []).map((o) => ({ titulo: recorte(o.titulo, 60), descripcion: recorte(o.texto, 220) })).filter((o) => o.titulo).slice(0, 4) })
    }
    if (accion === 'informe_fotos') {
      // Informe de avance con fotos: ordena y redacta lo que anotó el instalador.
      const fotos = (Array.isArray(cuerpo.fotos) ? cuerpo.fotos : []).slice(0, 40).map((f, i) => ({ n: i + 1, texto: recorte((f as { texto?: unknown })?.texto, 600) }))
      if (!fotos.length && !recorte(cuerpo.introduccion, 10)) return responder({ error: 'Cargá al menos una foto o escribí la introducción.' }, 400)
      const pedido = `OBRA: ${recorte(cuerpo.obra, 120)}\nCLIENTE: ${recorte(cuerpo.cliente, 120)}\nFECHA: ${recorte(cuerpo.fecha, 40)}\nAVANCE DE LA OBRA: ${recorte(cuerpo.avance, 10)}%\nTÍTULO ACTUAL: ${recorte(cuerpo.titulo, 160)}\n\nINTRODUCCIÓN DEL INSTALADOR:\n${recorte(cuerpo.introduccion, 2000) || '(vacía)'}\n\nFOTOS:\n${fotos.map((f) => `${f.n}. ${f.texto || '(sin nota)'}`).join('\n') || '(sin fotos)'}\n\nCIERRE / PRÓXIMOS PASOS DEL INSTALADOR:\n${recorte(cuerpo.cierre, 1000) || '(vacío)'}`
      const esquema = { type: 'OBJECT', properties: {
        titulo: { type: 'STRING' }, introduccion: { type: 'STRING' }, cierre: { type: 'STRING' },
        fotos: { type: 'ARRAY', items: { type: 'OBJECT', properties: { n: { type: 'INTEGER' }, texto: { type: 'STRING' } }, required: ['n', 'texto'] } },
      }, required: ['titulo', 'introduccion', 'fotos', 'cierre'] }
      const r = await gemini(clave, pedido, esquema, SISTEMA_INFORME_FOTOS, 0.4) as { titulo?: string; introduccion?: string; cierre?: string; fotos?: { n: number; texto: string }[] }
      return responder({
        titulo: recorte(r.titulo, 160), introduccion: recorte(r.introduccion, 1500), cierre: recorte(r.cierre, 1000),
        fotos: fotos.map((f) => ({ n: f.n, texto: recorte((r.fotos ?? []).find((x) => Number(x.n) === f.n)?.texto, 700) || f.texto })),
      })
    }
    if (accion === 'resumen_dia') {
      const hechos = (Array.isArray(cuerpo.hechos) ? cuerpo.hechos : []).map((x) => recorte(x, 220)).filter(Boolean).slice(0, 60)
      const hoy = recorte(cuerpo.hoy, 60)
      const esquema = { type: 'OBJECT', properties: {
        saludo: { type: 'STRING' },
        puntos: { type: 'ARRAY', items: { type: 'OBJECT', properties: { icono: { type: 'STRING' }, texto: { type: 'STRING' }, ir: { type: 'STRING', enum: ['agenda', 'obras', 'presupuestos', 'cobranzas', 'personal', 'gastos', 'ninguno'] } }, required: ['icono', 'texto', 'ir'] } },
      }, required: ['saludo', 'puntos'] }
      const r = await gemini(clave, `HOY: ${hoy}\n\nDATOS:\n${hechos.map((h) => `- ${h}`).join('\n') || '(no hay nada pendiente)'}`, esquema, SISTEMA_RESUMEN_DIA, 0.5) as { saludo?: string; puntos?: { icono: string; texto: string; ir: string }[] }
      return responder({ saludo: recorte(r.saludo, 200), puntos: (r.puntos ?? []).slice(0, 5).map((x) => ({ icono: recorte(x.icono, 8), texto: recorte(x.texto, 260), ir: x.ir })).filter((x) => x.texto) })
    }
    return responder({ error: 'Acción desconocida' }, 400)
  } catch (e) {
    const m = (e as Error).message
    if (/tiempo\|/.test(m)) return responder({ error: `La IA tardó demasiado en responder y se cortó para no trabar la app. Probá de nuevo en un momento. Detalle: ${m.replace(/tiempo\|/g, '').slice(0, 300)}` }, 504)
    if (m.startsWith('clave|')) return responder({ error: `Google rechazó la clave de Gemini (GEMINI_API_KEY): ${m.slice(6)}` }, 400)
    if (m.startsWith('claude|')) return responder({ error: m.slice(7) }, 502)
    if (m.startsWith('límite|')) {
      const diario = /per ?day|PerDay|daily/i.test(m)
      return responder({ error: `${diario ? 'Se agotó el cupo gratuito de Gemini de hoy' : 'Se alcanzó el límite gratuito de Gemini por un rato: probá en un minuto'}. Detalle de Google: ${m.slice(7, 600)}` }, 429)
    }
    if (/high demand|overloaded|UNAVAILABLE| 503 /i.test(m)) return responder({ error: `La IA de Google está saturada en este momento (es temporal). Probá de nuevo en unos minutos.${Deno.env.get('ANTHROPIC_API_KEY') ? '' : ' Si cargás el secret ANTHROPIC_API_KEY, cuando Google esté saturado responde Claude.'}` }, 503)
    return responder({ error: `No se pudo generar el texto. Detalle de Google: ${m.slice(0, 600)}` }, 502)
  }
})
