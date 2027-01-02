/**
 * Runtime in-app Anime Notes coordinator built on top of `animeNotesCore.js`.
 * Keeps Shiro's short in-app show notes strictly separate from AniList `notes`,
 * MyAnimeList `comments`, and LocalList list-entry `notes`, with instant local persistence
 * and live UI reactivity across Home, Schedule, Library, Details, and ShowContextMenu.
 */
import { writable } from 'simple-store-svelte'
import { mediaCache } from '@/modules/cache.js'
import { tellNotSaved } from '@/modules/notSaved.js'
import { sanitizeLocalNotes, mergeLocalNotes } from '@/modules/lanSync/protocol.js'
import {
  MAX_NOTE_LENGTH,
  MAX_LABEL_LENGTH,
  NOTE_HUES,
  normalizeNoteKey,
  noteOf,
  parseAnimeNote,
  composeAnimeNote,
  noteHueFor,
  collectKnownNoteLabels,
  compareByNote,
  matchesNoteFilter
} from './animeNotesCore.js'

export {
  MAX_NOTE_LENGTH,
  MAX_LABEL_LENGTH,
  NOTE_HUES,
  normalizeNoteKey,
  noteOf,
  parseAnimeNote,
  composeAnimeNote,
  noteHueFor,
  collectKnownNoteLabels,
  compareByNote,
  matchesNoteFilter
}

const LOCAL_NOTES_KEY = 'shiro-local-anime-notes'

/** @returns {Record<string, { text: string, updatedAt: number }>} */
function readLocalNotes () {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(LOCAL_NOTES_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

let localNotesMap = readLocalNotes()

/**
 * Takes the notes over once they are stored. Not stored, the ones from before stay.
 * @param {Record<string, { text: string, updatedAt: number }>} map @param {{ isByItself?: boolean }} [o] as for `tellNotSaved`
 */
function keepLocalNotes (map, o) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LOCAL_NOTES_KEY, JSON.stringify(map))
  } catch (error) {
    console.warn('[animeNotes] could not save:', error?.message || error)
    tellNotSaved('Your note was not saved', o)
    return false
  }
  localNotesMap = map
  return true
}
const changeListeners = new Set()

/** Monotonic version counter bumped whenever any in-app note is saved, so all surfaces react immediately. */
export const notesVersion = writable(0)

/** Singleton editor state for `<AnimeNoteModal />` mounted once in `App.svelte`. */
export const noteEditorState = writable(null)

/**
 * Subscribe to in-app note changes (`source`: `'local'` or `'remote'`).
 * @param {(e: { source: 'local' | 'remote' }) => void} fn
 * @returns {() => void}
 */
export function onLocalNotesChange (fn) {
  if (typeof fn !== 'function') return () => {}
  changeListeners.add(fn)
  return () => changeListeners.delete(fn)
}

function emitNotesChange (source) {
  for (const fn of [...changeListeners]) {
    try { fn({ source }) } catch {}
  }
}

/**
 * A show's in-app note as it is now (strictly separate from AniList/MAL/LocalList `mediaListEntry.notes`).
 * @param {any} media
 * @returns {string}
 */
export function liveNoteOf (media) {
  if (media?.id == null) return ''
  const raw = localNotesMap[String(media.id)]?.text
  return typeof raw === 'string' ? raw : ''
}

/**
 * Open the in-app note editor for a show from anywhere in the app.
 * @param {any} media
 */
export function openNoteEditor (media, opts = {}) {
  if (!media?.id) return
  const latest = mediaCache.value?.[media.id] || media
  noteEditorState.set({ media: latest, openedAt: Date.now(), onBack: typeof opts?.onBack === 'function' ? opts.onBack : null })
}

export function closeNoteEditor ({ back = false } = {}) {
  const prev = noteEditorState.value
  noteEditorState.set(null)
  if (back && typeof prev?.onBack === 'function') {
    queueMicrotask(() => { try { prev.onBack() } catch {} })
  }
}

/**
 * The shows with an in-app note on this device, by AniList id.
 * @returns {number[]}
 */
export function localNoteIds () {
  const ids = []
  for (const [id, entry] of Object.entries(localNotesMap)) {
    const n = Number(id)
    if (Number.isInteger(n) && n > 0 && String(entry?.text || '').trim()) ids.push(n)
  }
  return ids
}

/**
 * Gather all distinct in-app note labels saved in Shiro (never mixing AniList/MAL list notes).
 * @param {any[]} [extraEntries]
 * @param {{ limit?: number }} [opts]
 */
export function getKnownNoteLabels (extraEntries = [], opts = {}) {
  const localEntries = []
  for (const [id, entry] of Object.entries(localNotesMap)) {
    const text = typeof entry?.text === 'string' ? entry.text : ''
    if (!text.trim()) continue
    const numId = Number(id)
    localEntries.push({
      id: Number.isSafeInteger(numId) && numId > 0 ? numId : id,
      text,
      updatedAt: entry?.updatedAt || 0
    })
  }
  return collectKnownNoteLabels([...localEntries, ...(extraEntries || [])], opts)
}

/**
 * Snapshot of all local in-app notes (including empty clear tombstones) for LAN & Remote Host sync.
 * @returns {{ entries: Record<string, { text: string, updatedAt: number }> } | null}
 */
export function getLocalNotesSnapshot () {
  return sanitizeLocalNotes({ entries: localNotesMap })
}

/**
 * Merge incoming in-app notes from a LAN peer or PC Remote Host using deterministic LWW timestamps.
 * @param {any} incoming
 * @returns {boolean}
 */
export function applyRemoteLocalNotes (incoming) {
  const { localNotes, changed } = mergeLocalNotes({ entries: localNotesMap }, incoming)
  if (!changed) return false
  if (!keepLocalNotes(localNotes?.entries ? { ...localNotes.entries } : {}, { isByItself: true })) return false
  notesVersion.update((n) => n + 1)
  emitNotesChange('remote')
  return true
}

/**
 * Save (or clear with `''`) a show's in-app note locally in Shiro.
 * Never alters AniList/MAL/LocalList list-entry notes or list status.
 * @param {any} media
 * @param {string} nextNoteText
 * @returns {Promise<{ ok: boolean, notes: string, addedToPlanning: boolean }>}
 */
export async function saveAnimeNote (media, nextNoteText) {
  if (!media?.id) return { ok: false, notes: '', addedToPlanning: false }
  const cleanNote = String(nextNoteText || '').slice(0, MAX_NOTE_LENGTH)
  const key = String(media.id)
  const prevAt = Number(localNotesMap[key]?.updatedAt) || 0
  const nextAt = Math.max(Math.floor(Date.now() / 1000), prevAt + 1)
  const nextMap = { ...localNotesMap }
  if (cleanNote.trim()) {
    nextMap[key] = { text: cleanNote, updatedAt: nextAt }
  } else if (localNotesMap[key]) {
    // Keep a cleared tombstone with newer timestamp so clearing syncs across LAN / Remote Host.
    nextMap[key] = { text: '', updatedAt: nextAt }
  } else {
    return { ok: true, notes: '', addedToPlanning: false }
  }
  if (!keepLocalNotes(nextMap)) return { ok: false, notes: liveNoteOf(media), addedToPlanning: false }
  notesVersion.update((n) => n + 1)
  emitNotesChange('local')
  return { ok: true, notes: cleanNote, addedToPlanning: false }
}
