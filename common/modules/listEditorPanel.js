import { writable } from 'simple-store-svelte'

/** The show the standalone list editor modal is open on, or null. @type {import('simple-store-svelte').Writable<any>} */
export const listEditorMedia = writable(null)

/** Open the standalone list editor modal for any show card (without opening DetailsModal). @param {any} media */
export function openListEditor (media) {
  if (media?.id) listEditorMedia.value = media
}

export function closeListEditor () {
  listEditorMedia.value = null
}
