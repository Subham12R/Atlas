/* Mermaid, loaded on first use: diagram source to SVG, and SVG to a data URL for <img>. */

let mermaidReady: Promise<typeof import('mermaid').default> | null = null
function loadMermaid(): Promise<typeof import('mermaid').default> {
  mermaidReady ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'neutral',
      // Plain SVG text instead of HTML labels, so the diagram also draws inside an <img>.
      htmlLabels: false,
      flowchart: { htmlLabels: false, curve: 'basis' },
      fontFamily: '-apple-system, "Helvetica Neue", Arial, sans-serif',
      suppressErrorRendering: true
    })
    return mermaid
  })
  return mermaidReady
}

let renders = 0
export async function renderMermaid(code: string): Promise<string> {
  const mermaid = await loadMermaid()
  renders += 1
  const { svg } = await mermaid.render(`atlas-diagram-${renders}`, code)
  return svg
}

export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return `data:image/svg+xml;base64,${btoa(binary)}`
}
