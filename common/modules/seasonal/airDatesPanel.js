/**
 * The "Air dates" window of a show (owner 2026-11-11; the rows are airDates.js's): which show it is open on, and the show's air
 * times.
 *
 * Air times: the show's own data holds the first of them (AniList gives a show's entry 25 at most, the oldest first), so the
 * latest are asked for when the window opens: one request, the newest 50 (next episodes included); "Earlier episodes" asks for
 * the 50 before those. Nothing is asked until the window is opened.
 */
import { writable } from 'simple-store-svelte'
import { anilistClient } from '@/modules/providers/anilist/anilist.js'
import { getAniMappings } from '@/modules/anime/anime.js'
import { aniZipAirTimes } from './airDates.js'
import Debug from 'debug'

const debug = Debug('ui:seasonal:airDates')

/** The show the window is open on, or null. @type {import('simple-store-svelte').Writable<any>} */
export const airDatesMedia = writable(null)
/** @type {(() => void) | null} */
let onAirDatesBack = null

/** @param {any} media AniList media @param {{ onBack?: (() => void) | null }} [opts] */
export function openAirDates (media, opts = {}) {
  if (!media?.id) return
  onAirDatesBack = typeof opts?.onBack === 'function' ? opts.onBack : null
  airDatesMedia.value = media
}
export function closeAirDates ({ back = false } = {}) {
  const cb = onAirDatesBack
  onAirDatesBack = null
  airDatesMedia.value = null
  if (back && typeof cb === 'function') {
    queueMicrotask(() => { try { cb() } catch {} })
  }
}

/** Whether the show can have air dates (AniList schedule, or an older/completed series that ani.zip can supply). @param {any} media */
export function hasAirDates (media) {
  if (!media?.id) return false
  if (media.airingSchedule?.nodes?.length || media.nextAiringEpisode?.airingAt) return true
  return media.format !== 'MOVIE' && (Number(media.episodes) > 1 || !!media.startDate?.year)
}

/** Fallback air dates from `ani.zip` (TVDB/AniDB) for older completed shows where AniList has no `airingSchedules`. */
export async function aniZipAirTimesFor (media) {
  if (!media?.id) return []
  try {
    const mappings = await getAniMappings({ id: media.id, idMal: media.idMal })
    return aniZipAirTimes(mappings)
  } catch (error) {
    debug(`ani.zip air dates of ${media.id}: ${error?.message || error}`)
    return []
  }
}

/** The air times the show's own data carries. @param {any} media @returns {Array<{ episode: number, airingAt: number }>} */
export function ownAirTimes (media) {
  return [...(Array.isArray(media?.airingSchedule?.nodes) ? media.airingSchedule.nodes : []), ...(media?.nextAiringEpisode?.airingAt ? [media.nextAiringEpisode] : [])]
}

const QUERY = /* js */`
  query($id: Int, $page: Int) {
    Page(page: $page, perPage: 50) {
      pageInfo { hasNextPage }
      airingSchedules(mediaId: $id, sort: TIME_DESC) { airingAt, episode }
    }
  }`

const AIR_TIMES_CACHE_TTL_MS = 15 * 60 * 1000
const AIR_TIMES_CACHE_MAX = 80
/** @type {Map<string, { at: number, result: { times: Array<{ episode: number, airingAt: number }>, more: boolean, failed: boolean } }>} */
const airTimesCache = new Map()
/** @type {Map<string, Promise<{ times: Array<{ episode: number, airingAt: number }>, more: boolean, failed: boolean, error?: unknown }>>} */
const airTimesInFlight = new Map()

/**
 * One page of the show's air times, newest first (page 1: the newest 50). Never rejects: a failed request gives none and says so.
 * @param {number} id AniList id @param {number} page
 * @returns {Promise<{ times: Array<{ episode: number, airingAt: number }>, more: boolean, failed: boolean, error?: unknown }>}
 */
export async function airTimesPage (id, page = 1) {
  const key = `${Number(id)}:${Number(page)}`
  const hit = airTimesCache.get(key)
  if (hit && Date.now() - hit.at < AIR_TIMES_CACHE_TTL_MS) return hit.result
  if (airTimesInFlight.has(key)) return airTimesInFlight.get(key)
  const job = (async () => {
    try {
      const res = await anilistClient.alRequest(QUERY, { id: Number(id), page })
      const got = res?.data?.Page
      if (!got) return { times: [], more: false, failed: true, error: res?.errors || res }
      const result = { times: (got.airingSchedules || []).filter((n) => Number.isFinite(Number(n?.episode)) && Number(n?.airingAt) > 0), more: got.pageInfo?.hasNextPage === true, failed: false }
      airTimesCache.delete(key)
      airTimesCache.set(key, { at: Date.now(), result })
      if (airTimesCache.size > AIR_TIMES_CACHE_MAX) airTimesCache.delete(airTimesCache.keys().next().value)
      return result
    } catch (error) {
      debug(`air times of ${id}, page ${page}: ${error?.message || error}`)
      return { times: [], more: false, failed: true, error }
    } finally {
      airTimesInFlight.delete(key)
    }
  })()
  airTimesInFlight.set(key, job)
  return job
}
