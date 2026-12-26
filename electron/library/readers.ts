import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Document text extraction for the M4 library: .md/.txt read directly,
 * .pdf via pdf-parse v2 (class API: new PDFParse({data}) -> getText()).
 * Pure module otherwise; callers pass absolute paths.
 */

export interface DocText {
  title: string
  text: string
}

export async function readDocument(filePath: string): Promise<DocText> {
  const ext = path.extname(filePath).toLowerCase()
  const base = path.basename(filePath, ext)

  if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    const text = fs.readFileSync(filePath, 'utf8')
    return { title: titleFromMarkdown(text) ?? base, text }
  }

  if (ext === '.pdf') {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { PDFParse } = require('pdf-parse')
    const parser = new PDFParse({ data: fs.readFileSync(filePath) })
    try {
      const result = await parser.getText()
      const parts: string[] =
        Array.isArray(result?.pages) && result.pages.length
          ? result.pages.map((p: { text?: string }) => p?.text ?? '')
          : [String(result?.text ?? '')]
      // Strip pdf-parse's "-- N of M --" page markers; they are noise for
      // chunking/embedding.
      const text = parts.join('\n').replace(/--\s*\d+\s+of\s+\d+\s--/g, ' ')
      return { title: base, text }
    } finally {
      try {
        await parser.destroy()
      } catch {
        /* parser already torn down */
      }
    }
  }

  throw new Error(`unsupported file type '${ext || '(none)'}' - use .md, .txt, or .pdf`)
}

function titleFromMarkdown(text: string): string | null {
  const m = text.match(/^\s*#\s+(.+?)\s*$/m)
  return m ? m[1].trim() : null
}
