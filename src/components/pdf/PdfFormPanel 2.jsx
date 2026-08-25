import { useEffect, useState } from 'react'
import { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFOptionList } from 'pdf-lib'
import { ClipboardList } from 'lucide-react'
import { loadPdfSourceBytes, savePdfEdits } from '@/lib/storage'

// Fills an existing PDF's AcroForm fields — reads them via pdf-lib, edits
// happen in this panel (not by clicking the rendered widgets on the page;
// that needs pdf.js's editable AnnotationLayer, a separate integration this
// pass didn't take on), Apply re-saves the book's own file.
//
// Deliberately blocked while page/annotation edits are pending: pdf-lib's
// copyPages (what the sheets/annotation export pipeline uses) doesn't
// reliably carry a document's AcroForm field tree along with copied widget
// annotations, so mixing the two pipelines risked a form that silently
// stopped working. Values here always start from the untouched file instead.
export default function PdfFormPanel({ activeBook, hasPendingEdits, onApplied }) {
  const [fields, setFields] = useState(null) // null = loading
  const [values, setValues] = useState({})
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (hasPendingEdits) { setFields([]); return }
    let cancelled = false
    async function load() {
      try {
        const bytes = await loadPdfSourceBytes(activeBook)
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
        const form = doc.getForm()
        const list = form.getFields().map(describeField).filter(Boolean)
        if (cancelled) return
        setFields(list)
        setValues(Object.fromEntries(list.map(f => [f.name, f.value])))
      } catch (err) {
        if (!cancelled) { console.error('[PdfFormPanel] load failed', err); setError('Could not read this PDF\'s form fields.') }
      }
    }
    load()
    return () => { cancelled = true }
  }, [activeBook, hasPendingEdits])

  function describeField(field) {
    const name = field.getName()
    if (field instanceof PDFTextField) return { name, kind: 'text', value: field.getText() || '' }
    if (field instanceof PDFCheckBox) return { name, kind: 'checkbox', value: field.isChecked() }
    if (field instanceof PDFDropdown) return { name, kind: 'select', options: field.getOptions(), value: field.getSelected()[0] || '' }
    if (field instanceof PDFOptionList) return { name, kind: 'select', options: field.getOptions(), value: field.getSelected()[0] || '' }
    if (field instanceof PDFRadioGroup) return { name, kind: 'select', options: field.getOptions(), value: field.getSelected()[0] || '' }
    return null // signature fields etc. — out of scope
  }

  async function handleApply() {
    setSaving(true)
    setError(null)
    try {
      const bytes = await loadPdfSourceBytes(activeBook)
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
      const form = doc.getForm()
      for (const f of fields) {
        const field = form.getField(f.name)
        const val = values[f.name]
        if (f.kind === 'text' && field instanceof PDFTextField) field.setText(val || '')
        else if (f.kind === 'checkbox' && field instanceof PDFCheckBox) { val ? field.check() : field.uncheck() }
        else if (f.kind === 'select' && val) {
          try { field.select(val) } catch { /* value no longer a valid option — skip */ }
        }
      }
      const out = await doc.save()
      await savePdfEdits(activeBook, out)
      onApplied?.()
    } catch (err) {
      console.error('[PdfFormPanel] apply failed', err)
      setError('Could not save these field values.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside style={{
      width: 240, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      background: 'var(--surface)', borderRight: '1px solid var(--border)',
      borderTopRightRadius: 12, borderBottomRightRadius: 12,
    }}>
      <div style={{ padding: '10px 10px 8px' }}>
        <span style={{
          display: 'inline-block', fontSize: 11, fontWeight: 700, color: 'var(--accent)',
          background: 'var(--accentSoft, rgba(74,163,255,0.16))', borderRadius: 5, padding: '2px 8px',
          textTransform: 'uppercase', letterSpacing: 0.4,
        }}>Form Fields</span>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {hasPendingEdits && (
          <div style={{ padding: '4px 12px', fontSize: 11.5, color: 'var(--textDim)', lineHeight: 1.5 }}>
            Save your page/annotation edits first (⌘S), then come back to fill in fields.
          </div>
        )}
        {!hasPendingEdits && fields === null && <div style={{ padding: '4px 12px', fontSize: 12, color: 'var(--textDim)' }}>Loading…</div>}
        {!hasPendingEdits && fields?.length === 0 && (
          <div style={{ padding: '4px 12px', display:'flex', flexDirection:'column', alignItems:'center', gap:8, textAlign:'center', color:'var(--textDim)' }}>
            <ClipboardList size={22} strokeWidth={1.3} style={{ opacity: 0.4 }} />
            <span style={{ fontSize: 11.5 }}>This PDF has no fillable form fields.</span>
          </div>
        )}

        {!hasPendingEdits && fields && fields.length > 0 && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 10px' }}>
              {fields.map(f => (
                <label key={f.name} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
                  <span style={{ color: 'var(--textDim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                  {f.kind === 'text' && (
                    <input value={values[f.name] || ''} onChange={e => setValues(v => ({ ...v, [f.name]: e.target.value }))}
                      style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)', fontSize: 12, padding: '4px 6px', outline: 'none' }} />
                  )}
                  {f.kind === 'checkbox' && (
                    <input type="checkbox" checked={!!values[f.name]} onChange={e => setValues(v => ({ ...v, [f.name]: e.target.checked }))}
                      style={{ width: 15, height: 15, alignSelf: 'flex-start' }} />
                  )}
                  {f.kind === 'select' && (
                    <select value={values[f.name] || ''} onChange={e => setValues(v => ({ ...v, [f.name]: e.target.value }))}
                      style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)', fontSize: 12, padding: '4px 6px', outline: 'none' }}>
                      <option value="">—</option>
                      {f.options.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  )}
                </label>
              ))}
            </div>
            {error && <div style={{ padding: '8px 10px 0', fontSize: 11, color: '#f85149' }}>{error}</div>}
            <button onClick={handleApply} disabled={saving} style={{
              margin: '10px 10px 0', padding: '6px 0', background: 'var(--accent)', color: 'var(--bg)',
              border: 'none', borderRadius: 6, fontSize: 11.5, fontWeight: 600, cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.6 : 1,
            }}>
              {saving ? 'Saving…' : 'Apply to PDF'}
            </button>
          </>
        )}
      </div>
    </aside>
  )
}
