// Descargar un archivo generado en la app (PDF, etc.).
// En iPhone/iPad un link de descarga abre el PDF como "blob:https://…" con la
// dirección de la página arriba. Ahí se usa la hoja de compartir de iOS, que
// muestra el nombre del archivo y permite "Guardar en Archivos" o mandarlo.
const esIOS = () => typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

export async function descargarArchivo(blob: Blob, nombre: string, titulo?: string): Promise<void> {
  if (esIOS()) {
    const file = new File([blob], nombre, { type: blob.type || 'application/pdf' })
    if (navigator.canShare?.({ files: [file] }) && navigator.share) {
      try { await navigator.share({ files: [file], title: titulo ?? nombre }); return } catch (e) { if (e instanceof Error && e.name === 'AbortError') return }
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = nombre
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
