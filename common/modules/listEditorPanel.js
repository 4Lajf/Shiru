import { writable } from 'simple-store-svelte'

/** The standalone list editor modal state (`{ media, onBack }` or null). @type {import('simple-store-svelte').Writable<{ media: any, onBack?: (() => void) | null } | null>} */
export const listEditorState = writable(null)

/** Open the standalone list editor modal for any show card (without opening DetailsModal). @param {any} media @param {{ onBack?: (() => void) | null }} [opts] */
export function openListEditor (media, opts = {}) {
  if (!media?.id) return
  listEditorState.value = { media, onBack: typeof opts?.onBack === 'function' ? opts.onBack : null }
}

/** Close the standalone list editor modal. When `back` is true, invokes the opener's `onBack` callback (e.g. returning to the TV context menu). */
export function closeListEditor ({ back = false } = {}) {
  const prev = listEditorState.value
  listEditorState.value = null
  if (back && typeof prev?.onBack === 'function') {
    queueMicrotask(() => {
      try { prev.onBack?.() } catch {}
    })
  }
}
