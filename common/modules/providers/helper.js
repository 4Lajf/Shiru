import { alToken, malToken, settings, sync, isAuthorized, profiles } from '@/modules/settings.js'
import { shownByAdult } from '@/modules/anime/adultContent.js'
import { anilistClient } from '@/modules/providers/anilist/anilist.js'
import { malClient } from '@/modules/providers/myanimelist/myanimelist.js'
import { loadedDubs } from '@/modules/anime/loadedDubs.js'
import { cache, mediaCache, mapStatus } from '@/modules/cache.js'
import { getMediaMaxEp, hasZeroEpisode } from '@/modules/anime/anime.js'
import { resetAnimeProgress } from '@/modules/anime/animeprogress.js'
import { readNotification } from '@/modules/notification/manager.js'
import { matchKeys, isValidNumber } from '@/modules/util.js'
import { getProfileKey } from '@/modules/profileKey.js'
import { status as networkStatus } from '@/modules/networking.js'
import { plainStatusLine } from '@/modules/plainWords.js'
import { userListAnswer, LIST_NOT_LOADED } from '@/modules/providers/userListAnswer.js'
import { createListRecovery } from '@/modules/providers/listRecovery.js'
import { nextListState, mergeSavedEntry, siteIsFailing } from '@/modules/providers/listSyncRules.js'
import { malRefused } from '@/modules/providers/lib/refusedUpdates.js'
import { malDates } from '@/modules/providers/malDate.js'
import { toFuzzy, addWaiting, smileyOf, starsOf } from '@/modules/providers/listEditor.js'
import { localClient, localMediaListEntry, hasList, keepsList } from '@/modules/localList/index.js' // R344: signed out, the list on this device
import { toast } from 'svelte-sonner'
import Debug from 'debug'
const debug = Debug('ui:helper')

/** How long what goes by the list waits for it to be read again: the checks after it wait as well. */
const LIST_WAIT_MS = 60_000

/** Whether a linked profile is one of AniList; the others are of MyAnimeList. @param {any} profile */
const isAniListProfile = (profile) => !!profile.viewer?.data?.Viewer?.avatar

/** A request that failed, as an answer that says so. @param {any} error */
const asRefusal = (error) => ({ data: null, errors: [error] })

/** A change without what each list has of its own: its rating, rewatches, dates, notes and lists. @param {Record<string, any>} [variables] */
const withoutOwnFields = ({ score: _score, repeat: _repeat, startedAt: _start, completedAt: _end, notes: _notes, private: _private, customLists: _lists, guessedDates: _guessed, ...shared } = {}) => shared

export default class Helper {

  static statusName = {
    CURRENT: 'Watching',
    PLANNING: 'Planning',
    COMPLETED: 'Completed',
    PAUSED: 'Paused',
    DROPPED: 'Dropped',
    REPEATING: 'Rewatching'
  }

  static sortMap(sort) {
    switch(sort) {
      case 'UPDATED_TIME_DESC':
        return 'list_updated_at'
      case 'STARTED_ON_DESC':
        return 'list_start_date_nan' // doesn't exist, therefore we use custom logic.
      case 'FINISHED_ON_DESC':
        return 'list_finish_date_nan' // doesn't exist, therefore we use custom logic.
      case 'PROGRESS_DESC':
        return 'list_progress_nan' // doesn't exist, therefore we use custom logic.
      case 'USER_SCORE_DESC':
        return 'list_score'
    }
  }

  static statusMap(status) {
    return mapStatus(status)
  }

  static airingMap(status) {
    switch(status) {
      case 'finished_airing':
        return 'FINISHED'
      case 'currently_airing':
        return 'RELEASING'
      case 'not_yet_aired':
        return 'NOT_YET_RELEASED'
    }
  }

  static getFuzzyDate(media, status) {
    const now = new Date()
    const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
    const whole = (date) => date?.year && date.month && date.day ? date : undefined
    const started = whole(media.mediaListEntry?.startedAt)
    const completed = whole(media.mediaListEntry?.completedAt)
    // A date known only in part (a year, or a year and month) is the entry's own too: left out, so the list keeps it as it is.
    const lacks = (date) => !date?.year
    let startedAt = started || (lacks(media.mediaListEntry?.startedAt) && ['CURRENT', 'REPEATING'].includes(status) ? today : undefined)
    let completedAt = completed || (lacks(media.mediaListEntry?.completedAt) && status === 'COMPLETED' ? today : undefined)
    const day = (date) => date.year * 10_000 + date.month * 100 + date.day
    if (startedAt && completedAt && day(startedAt) > day(completedAt)) {
      // A date the entry has is never moved for the sake of one made up here: a rewatch of a show with only a finish date gets no start.
      if (!started) startedAt = undefined
      else if (!completed) completedAt = startedAt
    }
    return { startedAt, completedAt }
  }

  /** The dates a status adds to an entry: today's where it has none. One it has is not named, so a save leaves the list's own alone. */
  static addedDates (entry, status) {
    return Object.fromEntries(Object.entries(this.getFuzzyDate({ mediaListEntry: entry }, status)).filter(([name, date]) => date && !entry?.[name]?.year))
  }

  /**
   * What a change made by hand goes by: the entry, and the dates its status adds. The app's copy can be older than the account's, so
   * the account is asked before a date is filled in, and when `ask` says the change builds on the entry.
   * @param {any} media @param {string | ((entry: any) => string)} status the new status, or how it follows from the entry
   * @param {{ ask?: boolean }} [o]
   * @returns {Promise<{ known: boolean, entry: any, status: string, dates: { startedAt?: any, completedAt?: any, guessedDates?: Record<string, any> } }>}
   *   `known: false`: the account did not answer. `guessedDates` are then only filled in when the change is sent later (`waitingNow`).
   */
  static async changeBasis (media, status, { ask = false } = {}) {
    const from = (entry) => {
      const next = typeof status === 'function' ? status(entry) : status
      return { entry, status: next, dates: this.addedDates(entry, next) }
    }
    const held = from(media.mediaListEntry || null)
    if (!this.isAuthorized() || !(ask || !held.entry || Object.keys(held.dates).length)) return { known: true, ...held }
    const live = await this.accountEntry(media)
    if (live.known) return { known: true, ...from(live.entry) }
    return { known: false, ...held, dates: Object.keys(held.dates).length ? { guessedDates: held.dates } : {} }
  }

  static sanitiseObject (object = {}) {
    const safe = {}
    for (const [key, value] of Object.entries(object)) {
      if (value && key !== 'homeRow') safe[key] = value
    }
    return safe
  }

  static isAniAuth() {
    return alToken
  }

  static isMalAuth() {
    return malToken
  }

  static isAuthorized() {
    return isAuthorized()
  }
  static hasList () { return hasList() } static keepsList () { return keepsList() } // R344: a list, the account's or this device's

  static getClient() {
    return this.isAniAuth() ? anilistClient : this.isMalAuth() ? malClient : localClient
  }

  static getUser() {
    return (alToken || malToken)?.viewer?.data?.Viewer
  }

  static getUserAvatar() {
    return this.getUser()?.avatar?.large || this.getUser()?.avatar?.medium || this.getUser()?.picture
  }

  /**
   * Formats an AniList 0–100 community/mean score (e.g. `82`, `74.38`) as a 0–10 decimal string (`8.2`, `7.4`).
   * @param {number | null | undefined} score
   * @returns {string | null}
   */
  static formatScore (score) {
    const n = Number(score)
    if (!Number.isFinite(n) || n <= 0) return null
    return (n / 10).toFixed(1)
  }

  /**
   * AniList media queries force `score(format: POINT_10)`. Convert that stored value into the
   * viewer's preferred ScoreFormat for display (see https://docs.anilist.co/reference/enum/scoreformat).
   * @param {number | null | undefined} scorePoint10
   * @param {string} [scoreFormat]
   * @param {number | null} [scoreRaw] the entry's exact score on 100, where it is known: the one on 10 is rounded
   * @returns {string | null}
   */
  static formatListScore (scorePoint10, scoreFormat, scoreRaw = null) {
    const point10 = (this.isAniAuth() && Number(scoreRaw) / 10) || Number(scorePoint10)
    if (!Number.isFinite(point10) || point10 <= 0) return null

    // MAL / non-AniList: scores are already 0–10.
    if (!this.isAniAuth()) {
      return Number.isInteger(point10) ? String(point10) : point10.toFixed(1)
    }

    const format = scoreFormat || this.getUser()?.mediaListOptions?.scoreFormat || 'POINT_10'
    // Breakpoints are defined on scoreRaw (0–100); POINT_10 storage → raw ≈ ×10.
    const raw = Math.min(100, Math.max(0, Math.round(point10 * 10)))

    switch (format) {
      case 'POINT_100':
        return String(raw)
      case 'POINT_10_DECIMAL':
        return (raw / 10).toFixed(1)
      case 'POINT_5':
        return `${starsOf(raw)}★`
      case 'POINT_3':
        return [':(', ':|', ':)'][smileyOf(raw) - 1]
      case 'POINT_10':
      default:
        return String(Math.floor(raw / 10))
    }
  }

  static isUserSort(variables) {
    return ['UPDATED_TIME_DESC', 'STARTED_ON_DESC', 'FINISHED_ON_DESC', 'PROGRESS_DESC', 'USER_SCORE_DESC'].includes(variables?.sort)
  }

  /**
   * @param {Record<string, any>} [variables]
   * @param {{ isRead?: boolean }} [o] `isRead`: something is decided by it, so the stored MyAnimeList list will not do while the site can
   *   be asked: it is waited for. Still `fromStale` afterwards, it could not be read.
   */
  static userLists(variables = {}, { isRead = false } = {}) {
    const client = this.getClient()
    const defaultSort = this.isAniAuth() ? 'UPDATED_TIME_DESC' : this.sortMap('UPDATED_TIME_DESC')
    const useCached = !this.isUserSort(variables) || !variables.sort || variables.sort === 'UPDATED_TIME_DESC'
    if (useCached && variables?.force) {
      return this.listRecovery(client, defaultSort).recover({ force: true }).then((forced) => {
        if (this.hasUserListData(forced) && !forced?.fromStale) client.userLists.value = Promise.resolve(forced)
        return userListAnswer(forced)
      })
    }
    const pending = useCached
      ? (client.userLists.value ?? client.getUserLists({ sort: defaultSort }))
      : client.getUserLists({ sort: (this.isAniAuth() ? variables.sort : this.sortMap(variables.sort)) })
    return Promise.resolve(pending).then(async res => {
      if (this.hasUserListData(res)) {
        if (useCached && !res.fromStale) this.listRecovery(client, defaultSort).reset()
        // The stored list is shown at once, and the site is asked again behind it, with the same pauses.
        else if (useCached && networkStatus.value !== 'offline') {
          const again = this.listRecovery(client, defaultSort).recover().then((fresh) => {
            if (!this.hasUserListData(fresh) || fresh.fromStale) return null
            client.userLists.value = Promise.resolve(fresh)
            return fresh
          }).catch((error) => debug('The list could not be read again', error))
          if (isRead && !this.isAniAuth()) {
            let timer
            const late = new Promise((resolve) => { timer = setTimeout(resolve, LIST_WAIT_MS) })
            const fresh = await Promise.race([again, late])
            clearTimeout(timer)
            if (fresh) return fresh
          }
        }
        return res
      }
      // An answer with neither data nor an error becomes one with the app's own line (userListAnswer.js): Home's rows show it.
      if (!useCached) return userListAnswer(res)
      // Live store can hold a failed/empty payload after a bad fetch: one recovery for every caller, with a growing pause after a
      // failed one (listRecovery.js). Each caller fetching for itself made 95 to 217 list requests in one to four minutes.
      const fresh = await this.listRecovery(client, defaultSort).recover()
      if (this.hasUserListData(fresh) && !fresh?.fromStale) client.userLists.value = Promise.resolve(fresh)
      return userListAnswer(fresh)
    })
  }

  /** @type {Map<string, ReturnType<typeof createListRecovery>>} */
  static listRecoveries = new Map()

  /** The one recovery of the signed-in account's list on its site (listRecovery.js). @param {any} client @param {string} defaultSort */
  static listRecovery (client, defaultSort) {
    const key = `${this.isAniAuth() ? 'anilist' : 'myanimelist'}:${client?.userID?.viewer?.data?.Viewer?.id ?? ''}`
    let recovery = this.listRecoveries.get(key)
    if (!recovery) {
      recovery = createListRecovery({ fetchFresh: () => client.getUserLists({ sort: defaultSort }, true, true), hasData: (res) => this.hasUserListData(res) && !res?.fromStale })
      this.listRecoveries.set(key, recovery)
    }
    return recovery
  }

  /** @param {any} res */
  static hasUserListData (res) {
    return this.isAniAuth() ? !!res?.data?.MediaListCollection?.lists : Array.isArray(res?.data?.MediaList)
  }

  /**
   * Validates a user-lists response and returns the status-bucketed list array.
   * @param {any} res
   * @returns {any[]}
   */
  static requireUserListBuckets (res) {
    if (!this.hasUserListData(res)) {
      const apiMessage = res?.errors?.[0]?.message
      throw new Error(apiMessage || LIST_NOT_LOADED)
    }
    return this.isAniAuth() ? res.data.MediaListCollection.lists : res.data.MediaList
  }

  static async entry(media, variables) {
    let res
    const isRepeating = media?.mediaListEntry?.status === 'REPEATING'
    if (!variables.token) {
      res = await this.getClient().entry(variables)
      const savedOk = Boolean(res?.data?.SaveMediaListEntry && !res?.errors?.length && !res?.error && res?.refusedBySite !== true)
      if (savedOk) {
        mediaCache.update((currentCache) => {
          const nextEntry = mergeSavedEntry(currentCache[media.id]?.mediaListEntry, res.data.SaveMediaListEntry)
          return { ...currentCache, [media.id]: { ...(currentCache[media.id] || media), mediaListEntry: nextEntry } }
        })
        readNotification({
          id: media.id,
          episode: res?.data?.SaveMediaListEntry?.progress,
          episodes: media.episodes
        })
      }
      // reset progress for series if we start a new rewatch.
      if (savedOk && media && variables.status === 'REPEATING' && !isRepeating) resetAnimeProgress(media.id)
    } else {
      if (variables.anilist) {
        res = await anilistClient.entry(variables)
      } else {
        res = await malClient.entry(variables)
      }
    }
    return res
  }

  static async delete(media, variables) {
    let res
    if (!variables.token) {
      const delVars = !this.isAuthorized() && media?.id && !variables?.idAni && !variables?.id
        ? { ...variables, idAni: media.id }
        : variables
      res = await this.getClient().delete(delVars)
      const deletedOk = Boolean(
        res && !res.errors?.length && !res.error &&
        (this.isAniAuth() || !this.isAuthorized() ? res?.data?.DeleteMediaListEntry?.deleted : !malRefused(res))
      )
      if (deletedOk) mediaCache.update((currentCache) => ({ ...currentCache, [media.id]: { ...currentCache[media.id], mediaListEntry: undefined } }))
    } else {
      if (variables.anilist) {
        res = await anilistClient.delete(variables)
      } else {
        res = await malClient.delete(variables)
      }
    }
    return res
  }

  /**
   * Puts a watched episode on the viewer's list, and on those of the linked profiles that follow it.
   * @param {{ media?: any, episode?: any, failed?: boolean }} filemedia
   */
  static async updateEntry(filemedia) {
    if (!filemedia.media || !this.keepsList()) return
    const madeAt = Date.now() // what the viewer does while this is saved is newer
    const { media, failed } = filemedia
    const cachedMedia = await cache.requestMedia(media?.id)
    debug(`Checking entry for ${cachedMedia?.title?.userPreferred}`)
    debug(`Media viability: ${cachedMedia?.status}, is from failed resolve: ${failed}`)
    if (failed) {
      toast.error('Progress not saved', {
        description: 'Unmatched file. Fix it in the File Manager.',
        duration: 9000
      })
      return
    }

    const watched = await this.#watchedEpisode(cachedMedia, filemedia.episode)
    if (!watched) return
    const { target, isUnbounded } = watched
    // The entry the app holds can be older than the account's: another device may have moved on, finished the show or rated it.
    // So the account's own is read right before a write, and only then: playback that changes nothing asks nothing.
    if (cachedMedia.mediaListEntry && !nextListState(cachedMedia.mediaListEntry, target)) return
    const { entry, ...read } = await this.#entryBeforeWatched(cachedMedia)
    const next = nextListState(entry, target)
    debug(`User's entry: ${entry?.status || 'NONE'} ep ${entry?.progress ?? 0}, watched ep ${target.progress} -> next: ${next ? `${next.status} ep ${next.progress}` : 'skip'}`)
    if (!next) return
    const rewatched = (next.repeat || 0) !== (entry?.repeat || 0)
    if (entry?.status === next.status && entry?.progress === next.progress && !rewatched) return

    debug(`Updating entry for ${cachedMedia.title.userPreferred}`)
    // Watching changes no rating, and the rewatch count only at the end of a rewatch: left out, the list keeps its own.
    const variables = {
      ...(rewatched ? { repeat: next.repeat } : {}),
      id: cachedMedia.id,
      status: next.status,
      episode: next.progress,
      lists: this.#listNames(entry),
      // Sent later: the account's entry is read then, and the rules above are applied to it again (`watchedNow`).
      watched: target
    }
    Object.assign(variables, this.getFuzzyDate({ ...cachedMedia, mediaListEntry: entry }, next.status))
    const totalEp = (!isUnbounded && getMediaMaxEp(cachedMedia)) || ''
    const epPart = totalEp ? `Ep ${target.progress}/${totalEp}` : `Ep ${target.progress}`
    const description = [anilistClient.title(cachedMedia), this.statusName[next.status], epPart].filter(Boolean).join(' · ')

    const res = await this.#saveWatched(cachedMedia, variables, { ...read, madeAt, description })
    if (!res) return
    // The viewer took the show off the list while its entry was read, and that stands: what was read is not shown either.
    if (res.isTakenOff) return this.#holdEntry(cachedMedia.id, () => undefined)
    const savedEntry = res.data?.SaveMediaListEntry || res.data?.mediaListEntry
    const savedOk = Boolean(savedEntry && !res.errors?.length && !res.error && res.refusedBySite !== true)
    if (savedOk) {
      this.#holdEntry(cachedMedia.id, (held) => mergeSavedEntry(mergeSavedEntry(entry, held), savedEntry))
      readNotification({
        id: media.id,
        episode: savedEntry.progress ?? variables.episode,
        episodes: cachedMedia.episodes
      })
      // reset progress for series if we start a new rewatch.
      if (next.status === 'REPEATING' && entry?.status !== 'REPEATING') resetAnimeProgress(media.id)
    }
    this.listToast(res, description, false, { silentSuccess: true })
    if (!savedOk) return
    for (const profile of profiles.value) {
      if (sync.value.includes(getProfileKey(profile))) await this.#saveWatchedToProfile(profile, cachedMedia, variables, { mainEntry: entry, madeAt, description })
    }
  }

  /** Changes the list entry the app holds of a show, if it holds the show. @param {number} id @param {(held: any) => any} change */
  static #holdEntry (id, change) {
    mediaCache.update((cur) => cur?.[id] ? { ...cur, [id]: { ...cur[id], mediaListEntry: change(cur[id].mediaListEntry) } } : cur)
  }

  /** The names of the custom lists an entry is on. */
  static #listNames (entry) {
    return entry?.customLists?.filter(list => list.enabled).map(list => list.name) || []
  }

  /**
   * What a played file counts as on the list, or null when it counts for nothing there.
   * @returns {Promise<{ target: { progress: number, totalEpisodes: number | null, mediaStatus: string }, isUnbounded: boolean } | null>}
   *   `isUnbounded`: nothing says how many episodes are out
   */
  static async #watchedEpisode (media, episode) {
    // Not yet released is allowed: sometimes anilist is slow at updating or a few episodes were potentially leaked. So is cancelled: some of it may have aired.
    // Some anime/OVA's can have a single episode, or some movies can have multiple episodes.
    const isSingle = (!media.episodes && (!isValidNumber(episode) || Number(episode) === 1)) || (media.format === 'MOVIE' && media.episodes === 1)
    const singleEpisode = isSingle ? 1 : 0
    const videoEpisode = (Number(episode) || singleEpisode) + (await hasZeroEpisode(media) ? 1 : 0)
    const mediaEpisode = getMediaMaxEp(media) || singleEpisode
    // A show with no count and no schedule (airing, on hold, cancelled): its highest episode is then at most the viewer's own progress,
    // which bounds nothing. A film's number is a part of its name, and nothing is known to be out of a show that is still to come.
    const isUnbounded = media.format !== 'MOVIE' && media.status !== 'NOT_YET_RELEASED' && !getMediaMaxEp({ ...media, mediaListEntry: { progress: 0 } })
    debug(`Episode viability: ${videoEpisode}, ${mediaEpisode}, ${singleEpisode}`)
    if (!videoEpisode || !Number.isInteger(videoEpisode)) return null // a recap between two episodes (7.5): lists count whole ones
    if (!isUnbounded && (!mediaEpisode || videoEpisode > mediaEpisode)) return null // resolved incorrectly
    // The show's end, when it is known: the last episode listed for a show without a count is only the newest one.
    const totalEpisodes = (media.episodes || media.format === 'MOVIE') ? (mediaEpisode || null) : null
    return { target: { progress: videoEpisode, totalEpisodes, mediaStatus: media.status }, isUnbounded }
  }

  /**
   * The list entry a watched episode is added to: the account's own where it can be asked, else what is known of it here.
   * @returns {Promise<{ entry: any, isKnown: boolean, unread?: any, heldAt?: number }>} `isKnown: false`: the site did not say what it has,
   *   never the same as "not on the list". `unread`: its answer, or the error, then. `heldAt`: when the entry read was last changed
   */
  static async #entryBeforeWatched (media) {
    const held = media.mediaListEntry || null
    if (this.isAuthorized() && !this.queuesOffline()) {
      if (!this.isAniAuth() && !media.idMal) return { entry: held, isKnown: true }
      try {
        const live = this.isAniAuth() ? await anilistClient.listEntry({ id: media.id }) : { data: { MediaList: await malClient.getAnimeListStatus(media.idMal) } }
        const entry = live?.data?.MediaList
        if (entry === undefined) return { entry: held, isKnown: false, unread: live }
        // MyAnimeList's answer has no id: the rest of what is held stays.
        if (held || entry) this.#holdEntry(media.id, () => entry && !this.isAniAuth() ? mergeSavedEntry(held, entry) : entry)
        return { entry, isKnown: true, heldAt: this.changedAt(entry) }
      } catch (err) {
        debug('The account\'s list entry could not be read before auto-update', err)
        return { entry: held, isKnown: false, unread: err }
      }
    }
    if (held) return { entry: held, isKnown: true }
    if (this.isAniAuth()) return { entry: null, isKnown: false } // offline: the entry is read when the change is sent (`watchedNow`)
    if (this.isMalAuth()) return this.#storedMalEntry(media)
    const local = localMediaListEntry(media.id) || null
    if (local) this.#holdEntry(media.id, () => local)
    return { entry: local, isKnown: true }
  }

  /** A show's entry on the MyAnimeList list that is stored here, for when the site is not asked. */
  static async #storedMalEntry (media) {
    try {
      const lists = await this.userLists()
      const found = lists?.data?.MediaList?.find((e) => e?.node?.id === media.idMal || e?.media?.id === media.id)
      const status = found?.node?.my_list_status || found?.list_status
      if (!status) return { entry: null, isKnown: Array.isArray(lists?.data?.MediaList) && !lists.fromStale }
      return {
        entry: {
          status: status.is_rewatching ? 'REPEATING' : this.statusMap(status.status),
          progress: status.num_episodes_watched || 0,
          score: status.score || 0,
          repeat: status.num_times_rewatched ?? status.number_times_rewatched ?? 0,
          ...malDates(status)
        },
        isKnown: true
      }
    } catch (err) {
      debug('The MyAnimeList list could not be read before auto-update', err)
      return { entry: null, isKnown: false }
    }
  }

  /**
   * Sends a watched episode to the viewer's list, or keeps it to be sent once the site answers.
   * @returns {Promise<any>} the answer; null when nothing was saved and the viewer was told, or what they did since stands
   */
  static async #saveWatched (media, variables, { isKnown, unread, heldAt, madeAt, description }) {
    // What the account has could not be read: a write could take a finished show back to Watching. It waits until it can be.
    if (!isKnown && !this.queuesOffline()) {
      if (this.canWait(unread)) return this.keepWatched(media, variables, madeAt)
      this.listToast(unread, description)
      return null
    }
    const res = this.isAniAuth()
      ? await anilistClient.entry(variables, { madeAt, heldAt })
      : this.isMalAuth()
        ? await malClient.malEntry(media, variables, { madeAt, heldAt }).catch(asRefusal)
        : await localClient.entry(variables)
    // Not known to be saved: the account is read again before it is sent, so one that did arrive is not sent twice.
    const isLost = this.isAuthorized() && !res?.isTakenOff && !res?.data?.SaveMediaListEntry && this.canWait(res)
    return isLost ? this.keepWatched(media, variables, madeAt) : (res || {})
  }

  /** The same for a linked profile, by what its own list has. */
  static async #saveWatchedToProfile (profile, media, { watched, ...variables }, { mainEntry, madeAt, description }) {
    if (!isAniListProfile(profile) && !media.idMal) return
    const keep = () => this.keepWatched(media, { ...variables, watched }, madeAt, profile)
    const linked = await this.linkedEntry(profile, media)
    if (!linked.known && !this.queuesOffline(profile)) {
      if (this.canWait(linked.failure)) keep()
      else this.listToast(linked.failure, description, profile)
      return
    }
    const next = nextListState(linked.entry, watched)
    if (!next) return
    let res = await this.#saveToProfile(profile, media, {
      ...withoutOwnFields(variables),
      watched,
      ...this.getFuzzyDate({ ...media, mediaListEntry: linked.entry }, next.status),
      status: next.status,
      episode: next.progress,
      lists: this.#listNames(linked.entry),
      ...(linked.known ? { repeat: next.repeat ?? (linked.entry?.repeat || 0) } : {})
    }, { linked, rating10: linked.known ? this.linkedRating10(linked.entry, mainEntry) : null, madeAt }).catch(asRefusal)
    if (res?.isTakenOff) return
    if (!res?.data?.SaveMediaListEntry && this.canWait(res)) {
      res = keep()
      if (!res) return
    }
    this.listToast(res, description, profile, { silentSuccess: true })
  }

  /**
   * Saves a change on a linked profile's list, with the rating on its site's own scale.
   * @param {any} profile @param {any} media @param {Record<string, any>} variables
   * @param {{ linked: { known: boolean, entry: any }, rating10: number | null, scoreRaw?: number | null, madeAt: number }} o `rating10`: null leaves
   *   the profile's rating alone; `scoreRaw`: the same rating as AniList has it, when it is known exactly
   */
  static async #saveToProfile (profile, media, variables, { linked, rating10, scoreRaw = null, madeAt }) {
    const times = { madeAt, heldAt: linked.known ? this.changedAt(linked.entry) : undefined }
    if (isAniListProfile(profile)) {
      return anilistClient.entry({ ...variables, ...(rating10 != null ? { score: scoreRaw ?? Math.round(rating10 * 10) } : {}), token: profile.token }, times)
    }
    return malClient.malEntry(media, { ...variables, ...(rating10 != null ? { score: Math.round(rating10) } : {}), token: profile.token, refresh_in: profile.refresh_in }, times)
  }

  /**
   * Whether a change made now is only queued and sent later: offline, with offline sync on, or on AniList until the viewer signs in again.
   * @param {any} [profile] a linked profile; the signed-in account without one
   */
  static queuesOffline (profile = null) {
    if (networkStatus.value.match(/offline/i) && settings.value.offlineSync) return true
    return Boolean((profile ? isAniListProfile(profile) : this.isAniAuth()) && anilistClient.tokenDropped?.(profile?.token))
  }

  /** Whether a watched episode a site could not take is kept and sent later: the site was failing, and changes may wait. @param {any} failure */
  static canWait (failure) {
    return siteIsFailing(failure) && (settings.value.offlineSync || !networkStatus.value.match(/offline/i))
  }

  /** When an entry read from a site was last changed there (seconds), 0 for none; undefined when it does not say. @param {any} entry */
  static changedAt (entry) {
    return entry ? entry.updatedAt : 0
  }

  /**
   * Keeps a watched episode in the queue of its site, which reads the account's entry before it sends it (`watchedNow`).
   * @param {any} media @param {Record<string, any>} variables with `watched` @param {number} madeAt when it was watched
   * @param {any} [profile] a linked profile; the signed-in account without one
   * @returns {{ data: { SaveMediaListEntry: Record<string, any> } } | null} the entry as it is shown until then; null when what the viewer
   *   did since (the show taken off the list, the episode set back) leaves nothing of it to save
   */
  static keepWatched (media, variables, madeAt, profile = null) {
    const isAniList = profile ? isAniListProfile(profile) : !!this.isAniAuth()
    const client = isAniList ? anilistClient : malClient
    const mediaId = isAniList ? media.id : media.idMal
    const change = client.mutationQueue.stillToSend('entry', mediaId, { ...variables, idMal: media.idMal, ...(profile ? { token: profile.token, refresh_in: profile.refresh_in } : {}) }, madeAt)
    if (!change) return null
    client.mutationQueue.enqueue('entry', mediaId, change, null, null, false, { madeAt })
    const { status, episode, repeat, startedAt, completedAt } = change
    const saved = { status, progress: episode, repeat, startedAt, completedAt, updatedAt: Math.floor(Date.now() / 1_000) }
    // On the list the app holds as well, as for a change made offline.
    if (isAniList && !profile) anilistClient.updateListEntry(media.id, mergeSavedEntry(cache.getMedia(media.id)?.mediaListEntry, saved)).catch((error) => debug('The kept episode could not be put on the list shown', error))
    else if (!profile) malClient.showWaiting({ ...change, id: media.id, idMal: media.idMal })
    return { data: { SaveMediaListEntry: saved } }
  }

  /**
   * A change made by playback while offline (`watched`, see `updateEntry`), as it is to be sent now that the account's entry was read:
   * null when that entry needs no change. Its rating is left out, so the account keeps its own. `isRewatch`: it was played after "Rewatch Now",
   * so a show the account has as completed starts over.
   * @param {any} entry the account's entry, null when the show is not on its list
   * @param {Record<string, any>} variables
   */
  static watchedNow (entry, { watched, isRewatch, score: _score, repeat: _repeat, startedAt, completedAt, ...variables }) {
    const startsOver = isRewatch && entry?.status === 'COMPLETED'
    if (startsOver) entry = { ...entry, status: 'REPEATING', progress: 0 }
    const next = nextListState(entry, watched) || (startsOver ? entry : null)
    if (!next) return null
    const dates = this.fittingDates({ startedAt, completedAt }, entry)
    return { ...variables, ...this.getFuzzyDate({ mediaListEntry: { startedAt: entry?.startedAt, completedAt: entry?.completedAt, ...dates } }, next.status), status: next.status, episode: next.progress, repeat: next.repeat ?? 0 }
  }

  /** Dates the app filled in, where the account has none and they fit the one it has (listEditor.js `addWaiting`). */
  static fittingDates (dates, entry, chosen = {}) {
    const given = Object.fromEntries(Object.entries(dates || {}).filter(([name, date]) => date?.year && chosen[name] === undefined))
    return addWaiting(chosen, { dates: given, lists: false }, entry, [])
  }

  /**
   * A change that waited, as it is to be sent now that the account's entry was read: playback by its own rules (`watchedNow`), and a
   * date the app filled in by itself only where the account has none. Null when nothing is left to send.
   * @param {any} entry the account's entry, null when the show is not on its list
   * @param {Record<string, any>} variables
   */
  static waitingNow (entry, { guessedDates, ...variables }) {
    if (variables.watched) return this.watchedNow(entry, variables)
    return this.fittingDates(guessedDates, entry, variables)
  }

  /**
   * What the signed-in account has for a show the app holds no entry of, asked now. `known: false` is no answer (offline included),
   * never "not on the list".
   * @returns {Promise<{ known: boolean, entry: any }>}
   */
  static async accountEntry (media) {
    const unknown = { known: false, entry: null }
    if (!media?.id || networkStatus.value.match(/offline/i)) return unknown
    try {
      if (this.isAniAuth()) {
        const entry = (await anilistClient.listEntry({ id: media.id }))?.data?.MediaList
        return entry === undefined ? unknown : { known: true, entry }
      }
      if (this.isMalAuth() && media.idMal) return { known: true, entry: await malClient.getAnimeListStatus(media.idMal) }
    } catch (err) {
      debug('Could not read the account\'s list entry', err)
    }
    return unknown
  }

  /**
   * What a linked profile's list has for a show. `known: false` is a read that failed, never "not on the list": a write based on it
   * must leave out the rating, rewatch count and dates, or it would wipe the ones the profile has. `failure`: what it failed with.
   * @returns {Promise<{ known: boolean, entry: any, failure?: any }>}
   */
  static async linkedEntry (profile, media) {
    try {
      if (!isAniListProfile(profile)) {
        return { known: true, entry: await malClient.getAnimeListStatus(media.idMal, { token: profile.token, refresh_in: profile.refresh_in }) }
      }
      const userID = profile.viewer.data.Viewer.id
      const live = await anilistClient.listEntry({ id: media.id, userID, token: profile.token }).catch(() => null)
      if (live?.data?.MediaList !== undefined) return { known: true, entry: live.data.MediaList }
      const answer = await anilistClient.getUserLists({ userID, token: profile.token })
      const lists = answer?.data?.MediaListCollection?.lists
      if (!Array.isArray(lists)) return { known: false, entry: null, failure: answer }
      return { known: true, entry: lists.flatMap(list => list.entries).find(({ media: listMedia }) => listMedia.id === media.id)?.media?.mediaListEntry || null }
    } catch (err) {
      debug('Could not read a linked profile\'s list entry', err)
      return { known: false, entry: null, failure: err }
    }
  }

  /** A linked profile's rating for a show on the 0-10 scale: its own, or the main profile's where it has none. */
  static linkedRating10 (profileEntry, mainEntry) {
    const rating = (entry) => entry?.scoreRaw != null ? Number(entry.scoreRaw) / 10 : (Number(entry?.score) || 0)
    return rating(profileEntry) || rating(mainEntry)
  }

  /**
   * Takes a show off a linked profile's list.
   * @returns {Promise<any>} the site's answer (MyAnimeList's says done for a show not on it); null when that list could not be read,
   *   undefined when the show is not on it
   */
  static async deleteLinkedEntry (profile, media) {
    const login = { token: profile.token, refresh_in: profile.refresh_in }
    if (!isAniListProfile(profile)) return media.idMal ? this.delete(media, { idMal: media.idMal, ...login }) : undefined
    const { known, entry } = await this.linkedEntry(profile, media)
    if (known && !entry) return undefined
    if (!known && !this.queuesOffline(profile)) return null
    return this.delete(media, { id: entry?.id, idAni: media.id, userID: profile.viewer.data.Viewer.id, ...login, anilist: true })
  }

  /** The linked profiles' shows whose last change ended a rewatch, so that taking it back takes the count back too. @type {Set<string>} */
  static #rewatchesGiven = new Set()

  /** Shows whose linked profiles are being told something -> the last of it. @type {Map<number, Promise<void>>} */
  static #linkedTurns = new Map()

  /**
   * Sync a status/progress update to any linked secondary profiles enabled in `sync`. Their rating, rewatches, dates and notes are
   * their own; only a rating the viewer just gave by hand is carried over (`syncScore`).
   * `onResult` is told each profile's answer (null: the save failed). `takenBack`: the finish date an undo takes off again;
   * `rewatchTakenBack`: so is the rewatch counted with it, on a profile that was given one.
   * `madeAt`: when the viewer made it. One change of a show goes after another: each reads the profile's entry first, and two at once both went by the same old one.
   */
  static syncLinkedProfiles (media, variables, options = {}) {
    const madeAt = Date.now() // now, and not when its turn comes
    const mine = (this.#linkedTurns.get(media?.id) || Promise.resolve()).catch(() => {}).then(() => this.#tellLinkedProfiles(media, variables, { madeAt, ...options }))
    this.#linkedTurns.set(media?.id, mine)
    const done = () => { if (this.#linkedTurns.get(media?.id) === mine) this.#linkedTurns.delete(media?.id) }
    mine.then(done, done)
    return mine
  }

  static async #tellLinkedProfiles (media, variables, { syncScore = false, score10 = null, scoreRaw = null, takenBack = null, rewatchTakenBack = false, madeAt, onResult } = {}) {
    if (!media?.id || !sync.value?.length) return
    const baseVars = withoutOwnFields(variables)
    // A change that names no status (the list editor leaves out what was not touched) still puts the show on a list it is not on.
    const varsFor = ({ known, entry }) => known && !entry && !baseVars.status
      ? { status: media.mediaListEntry?.status, episode: media.mediaListEntry?.progress, ...baseVars }
      : baseVars
    const rated10 = syncScore && Number.isFinite(Number(score10)) ? Math.max(0, Math.min(10, Math.round(Number(score10)))) : null
    const datesFor = (profileEntry) => {
      const dates = this.getFuzzyDate({ ...media, mediaListEntry: profileEntry }, baseVars.status)
      const added = takenBack?.year && ['year', 'month', 'day'].every((part) => profileEntry?.completedAt?.[part] === takenBack[part])
      return added ? { ...dates, completedAt: toFuzzy('') } : dates
    }
    const repeatFor = (profile, entry) => {
      const key = `${getProfileKey(profile)}:${media.id}`
      const repeat = Number(entry?.repeat) || 0
      const isGiven = this.#rewatchesGiven.delete(key)
      if (baseVars.status === 'COMPLETED' && entry?.status === 'REPEATING') {
        this.#rewatchesGiven.add(key)
        return repeat + 1
      }
      return rewatchTakenBack && isGiven && entry?.status === 'COMPLETED' ? Math.max(0, repeat - 1) : repeat
    }
    for (const profile of profiles.value || []) {
      if (!sync.value.includes(getProfileKey(profile))) continue
      if (!isAniListProfile(profile) && !media.idMal) continue
      try {
        const linked = await this.linkedEntry(profile, media)
        const repeat = repeatFor(profile, linked.entry)
        const res = await this.#saveToProfile(profile, media, {
          ...varsFor(linked),
          ...(baseVars.status && linked.known ? datesFor(linked.entry) : {}),
          ...(linked.known ? { repeat } : {})
        }, {
          linked,
          rating10: rated10 ?? (linked.known ? this.linkedRating10(linked.entry, media.mediaListEntry) : null),
          scoreRaw: rated10 != null ? scoreRaw : null,
          madeAt
        })
        if (!res?.isTakenOff) onResult?.(res, profile)
      } catch (err) {
        debug('Linked profile sync failed in setStatus', err)
        onResult?.(null, profile)
      }
    }
  }

  static listToast(res, description, profile, opts = {})  {
    const who = (profile ? ' for ' + profile.viewer.data.Viewer.name + (isAniListProfile(profile) ? ' (AniList)' : ' (MyAnimeList)')  : '')
    const savedOk = Boolean((res?.data?.mediaListEntry || res?.data?.SaveMediaListEntry) && !res?.errors?.length && !res?.error && res?.refusedBySite !== true)
    if (savedOk) {
      debug(`List Updated ${who}: ${description}`)
      if (!opts.silentSuccess && !profile) {
        toast.success('List updated', {
          description,
          duration: 5000
        })
      }
    } else {
      const errStatus = Number(
        res?.status ||
        res?.errors?.[0]?.status ||
        (res?.error === 'not_found' ? 404 : res?.error === 'forbidden' ? 403 : res?.error === 'invalid_token' ? 401 : 0)
      ) || 0
      const isMalTarget = profile ? !isAniListProfile(profile) : Boolean(this.isMalAuth())
      const siteName = isMalTarget ? 'MyAnimeList' : (profile || this.isAniAuth() ? 'AniList' : 'The site')
      const reason = plainStatusLine({ status: errStatus }, siteName) || 'Try again in a moment.'
      const errLine = [description, reason].filter(Boolean).join(' · ')
      debug(`Error: Failed to update user list${who} with: ${errLine}`)
      toast.error('List not updated' + who, {
        description: errLine,
        duration: 9000
      })
    }
  }

  /**
   * The list entries left by the chosen and the excluded tags. The list itself is read without tags (anilist.js queryListObjects):
   * the shows the app holds none of are asked about here, and one AniList does not answer about counts as having none.
   */
  static async filteredByTags (entries, { tag, tag_not }) {
    const names = (list) => (list || []).map(name => name.trim().toLowerCase())
    const [wanted, unwanted] = [names(tag), names(tag_not)]
    if (!wanted.length && !unwanted.length) return entries
    const held = (media) => media.tags ?? mediaCache.value?.[media.id]?.tags
    const missing = entries.filter(({ media }) => !held(media)).map(({ media }) => media.id)
    const asked = new Map(((missing.length && await anilistClient.searchAllIDS({ id: missing }))?.data?.Page?.media || []).map(media => [media.id, media.tags]))
    return entries.filter(({ media }) => {
      const tags = (held(media) ?? asked.get(media.id) ?? []).map(({ name }) => name.trim().toLowerCase())
      return wanted.every(name => tags.includes(name)) && !unwanted.some(name => tags.includes(name))
    })
  }

  static getPaginatedMediaList(page, perPage, variables, mediaList) {
    debug('Getting custom paged media list')
    // Here, before the pages are cut: AniList leaves them out only of the orders it sorts itself.
    mediaList = shownByAdult(mediaList, settings.value.adult, ({ media, node }) => media || (node?.anilist_id && mediaCache.value?.[node.anilist_id]) || node)
    // The list kept on this device knows every show's AniList id, also of one MyAnimeList does not have.
    const byAniListId = this.isAniAuth() || !this.isAuthorized()
    return (variables.hideSubs ? loadedDubs() : Promise.resolve()).then(async dubLists => {
      const ids = this.isAniAuth() ? (await this.filteredByTags(mediaList.filter(({ media }) => {
          if ((!variables.hideSubs || dubLists.dubbed.includes(media.idMal)) &&
            matchKeys(media, variables.search, ['title.userPreferred', 'title.english', 'title.romaji', 'title.native']) &&
            (!variables.genre || variables.genre.map(genre => genre.trim().toLowerCase()).every(genre => media.genres.map(genre => genre.trim().toLowerCase()).includes(genre))) &&
            (!variables.genre_not || !variables.genre_not.some(genre => media.genres?.some(own => own.trim().toLowerCase() === genre.trim().toLowerCase()))) &&
            (!variables.season || variables.season === media.season) &&
            (!variables.year || variables.year === media.seasonYear) &&
            (!variables.format || (Array.isArray(variables.format) && variables.format.includes(media.format)) || variables.format === media.format) &&
            (!variables.format_not || !(Array.isArray(variables.format_not) ? variables.format_not.includes(media.format) : variables.format_not === media.format)) &&
            (!variables.status || (typeof variables.status === 'string' && variables.status === media.status) || (Array.isArray(variables.status) && variables.status.includes(media.status))) &&
            (!variables.status_not || (typeof variables.status_not === 'string' && variables.status_not !== media.status) || (Array.isArray(variables.status_not) && !variables.status_not.includes(media.status))) &&
            (!variables.continueWatching || (media.status === 'FINISHED' || media.mediaListEntry?.progress < media.nextAiringEpisode?.episode - 1))) {
            return true
          }
        }), variables)).sort((a, b) => {
          if (this.isUserSort(variables)) {
            switch (variables.sort) {
              case 'STARTED_ON_DESC':
                return ((b.media?.mediaListEntry?.startedAt?.year || 0) * 10000 + (b.media?.mediaListEntry?.startedAt?.month || 0) * 100 + (b.media?.mediaListEntry?.startedAt?.day || 0))
                     - ((a.media?.mediaListEntry?.startedAt?.year || 0) * 10000 + (a.media?.mediaListEntry?.startedAt?.month || 0) * 100 + (a.media?.mediaListEntry?.startedAt?.day || 0))
              case 'FINISHED_ON_DESC':
                return ((b.media?.mediaListEntry?.completedAt?.year || 0) * 10000 + (b.media?.mediaListEntry?.completedAt?.month || 0) * 100 + (b.media?.mediaListEntry?.completedAt?.day || 0))
                     - ((a.media?.mediaListEntry?.completedAt?.year || 0) * 10000 + (a.media?.mediaListEntry?.completedAt?.month || 0) * 100 + (a.media?.mediaListEntry?.completedAt?.day || 0))
              case 'PROGRESS_DESC':
                const getSortValue = (media) => {
                  const progress = media?.mediaListEntry?.progress ?? 0
                  const totalEpisodes = media?.episodes ?? getMediaMaxEp(media) ?? 0
                  if (progress === 0) return Infinity
                  if (totalEpisodes === 0) return -progress
                  const distance = totalEpisodes - progress
                  return distance <= 0 ? -Infinity : distance
                }
                return getSortValue(a.media) - getSortValue(b.media)
              case 'USER_SCORE_DESC': // doesn't exist, AniList uses SCORE_DESC for both MediaSort and MediaListSort.
                return (b.media?.mediaListEntry?.score || 0) - (a.media?.mediaListEntry?.score || 0)
              case 'UPDATED_TIME_DESC':
                return (b.media?.mediaListEntry?.updatedAt || 0) - (a.media?.mediaListEntry?.updatedAt || 0)
            }
          }
          return 0
        }) // no need to handle sorting for this, we implemented sorting (above) for Anilist because Watching and Rewatching are separate lists. This is not the case for MyAnimeList, it uses "is_rewatching" boolean as an indicator instead.
          .map(({ media }) => (this.isUserSort(variables) ? media : media.id)) : mediaList.filter(({ node }) => {
          const mediaType = String(node.media_type || '').toUpperCase()
          const epDuration = Number(node.average_episode_duration) || 0
          if ((!variables.hideSubs || dubLists.dubbed.includes(node.id)) &&
            matchKeys(node, variables.search, ['title', 'alternative_titles.en', 'alternative_titles.ja', 'alternative_titles.romaji']) &&
            (!variables.season || variables.season.toLowerCase() === node.start_season?.season?.toLowerCase()) &&
            (!variables.year || variables.year === node.start_season?.year) &&
            (!variables.format || (Array.isArray(variables.format) ? (variables.format.includes(mediaType) || (variables.format.includes('TV_SHORT') && (mediaType === 'TV') && (epDuration < 1200))) && (!variables.format.includes('TV') || variables.format.includes('TV_SHORT') || (epDuration >= 1200)) : ((variables.format === mediaType) || ((variables.format === 'TV_SHORT') && (mediaType === 'TV') && (epDuration < 1200))) && ((variables.format !== 'TV') || (variables.format === 'TV_SHORT') || (epDuration >= 1200)))) &&
            (!variables.format_not || (Array.isArray(variables.format_not) ? !((variables.format_not.includes(mediaType) || (variables.format_not.includes('TV_SHORT') && (mediaType === 'TV') && (epDuration < 1200))) && (!variables.format_not.includes('TV') || variables.format_not.includes('TV_SHORT') || (epDuration >= 1200))) : !(((variables.format_not === mediaType) || ((variables.format_not === 'TV_SHORT') && (mediaType === 'TV') && (epDuration < 1200))) && ((variables.format_not !== 'TV') || (variables.format_not === 'TV_SHORT') || (epDuration >= 1200))))) &&
            (!variables.status || (typeof variables.status === 'string' && variables.status === this.airingMap(node.status)) || (Array.isArray(variables.status) && variables.status.includes(this.airingMap(node.status)))) &&
            (!variables.status_not || (typeof variables.status_not === 'string' && variables.status_not !== this.airingMap(node.status)) || (Array.isArray(variables.status_not) && !variables.status_not.includes(this.airingMap(node.status))))) {
            // api does not provide airing episode or tags, additionally genres are inaccurate and tags do not exist.
            return true
          }
        }).map(({ node }) => byAniListId ? node.anilist_id : node.id).filter(Boolean)
      if (!ids.length) return {}
      if (this.isUserSort(variables)) {
        debug(`Handling page media list with user specific sorting ${variables.sort}`)
        const updatedVariables = { ...variables }
        delete updatedVariables.sort // delete user sort as you can't sort by user specific sorting on AniList when logged into MyAnimeList.
        if (!this.isAniAuth()) delete updatedVariables.format // MyAnimeList series format can be different from Anilist, we don't need to include this since we just filtered what is needed above.
        const startIndex = (perPage * (page - 1))
        const endIndex = startIndex + perPage
        const paginatedIds = ids.slice(startIndex, endIndex)
        const hasNextPage = ids.length > endIndex
        const idIndexMap = paginatedIds.reduce((map, id, index) => { map[id] = index; return map }, {})
        return this.isAniAuth() ? {
          data: {
            Page: {
              pageInfo: {
                hasNextPage: hasNextPage
              },
              media: paginatedIds
            }
          }
        } : anilistClient.searchIDS({ page: 1, perPage, [byAniListId ? 'id' : 'idMal']: paginatedIds, ...this.sanitiseObject(updatedVariables) }).then(res => {
          res.data.Page.pageInfo.hasNextPage = hasNextPage
          res.data.Page.media = res.data.Page.media.sort((a, b) => { return byAniListId ? idIndexMap[a.id] - idIndexMap[b.id] : idIndexMap[a.idMal] - idIndexMap[b.idMal] })
          return res
        })
      } else {
        debug(`Handling page media list with non-specific sorting ${variables.sort}`)
        return anilistClient.searchIDS({ page, perPage, ...({[byAniListId ? 'id' : 'idMal']: ids}), ...this.sanitiseObject(variables), sort: variables.sort || 'TRENDING_DESC' }).then(res => {
          return res
        })
      }
    })
  }
}
