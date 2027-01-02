/**
 * Mobile Offline Cache — downloads already-saved episodes from the paired Shiro PC or
 * `anime-release-index` server over fast LAN/Tailscale HTTP into local Android storage
 * so phones/tablets can watch offline on commutes/flights with zero mobile torrenting.
 *
 * Strictly disabled on Android TV (`SUPPORTS.isTV`) to preserve R528 stream-only rules.
 */
import { decodeSubtitleBytes } from '@/modules/player/subtitleEncoding.js'
import { writable } from 'simple-store-svelte'
import { toast } from 'svelte-sonner'
import { cache, caches } from '@/modules/cache.js'
import { settings } from '@/modules/settings.js'
import { SUPPORTS } from '@/modules/support.js'
import { ANDROID } from '@/modules/bridge.js'
import { normalizeRemoteServerConfig, normalizeServerUrl, remoteServerConfigured } from './protocol.js'
import { withOwnSubtitles } from './adapters.js'
import { episodeNumber } from '../anime/joinedFile.js'
import { offlineFilesOf, offlineFilesOfOthers } from './offlineShared.js'
import { confirmCellularMedia, isMeteredCellularAsync } from '@/modules/cellularGuard.js'
import Debug from 'debug'

const debug = Debug('ui:offline-cache')
const CACHE_KEY = 'offlineRemoteEpisodes'
const OFFLINE_DIR = 'ShiroOffline'
const SAFE_EPISODE_ID_RX = /^[A-Za-z0-9_-]{1,128}$/
const ALLOWED_VIDEO_EXTS = new Set(['.mkv', '.mp4', '.webm', '.avi', '.mov', '.m4v', '.ts'])
const ALLOWED_SUB_EXTS = new Set(['ass', 'ssa', 'srt', 'vtt', 'sub'])
const ALLOWED_AUDIO_EXTS = new Set(['m4a', 'mka', 'aac', 'flac', 'opus', 'ogg', 'mp3', 'ac3', 'eac3', 'dts', 'wav'])

/** @type {import('simple-store-svelte').Writable<Record<string, any>>} */
export const offlineEpisodes = writable({})
/** Active offline HTTP downloads keyed by remoteEpisodeId: `{ id, name, progress, receivedBytes, totalBytes }`. */
export const offlineDownloads = writable({})

const activeAborts = new Map()
/** Goes up with every "stop all": a save still getting ready, and the rest of an automatic run, see that they were stopped too. */
let stopCount = 0
const inFlightExpectedBytes = new Map()
let loaded = false
let partSweepPromise = null
let mapMutationChain = Promise.resolve()

function withMapLock (fn) {
  const next = mapMutationChain.then(fn, fn)
  mapMutationChain = next.catch(() => {})
  return next
}

export function isValidOfflineEpisodeId (id) {
  return typeof id === 'string' && SAFE_EPISODE_ID_RX.test(id)
}

function isSafeOfflineRelPath (relPath) {
  if (typeof relPath !== 'string' || !relPath.startsWith(`${OFFLINE_DIR}/`)) return false
  if (relPath.includes('\\') || relPath.includes('..') || relPath.includes('\0')) return false
  const rest = relPath.slice(OFFLINE_DIR.length + 1)
  return Boolean(rest) && !rest.includes('/') && rest !== '.' && rest !== '..'
}

export function isOfflineCacheSupported () {
  return Boolean(SUPPORTS.isAndroid && !SUPPORTS.isTV)
}

function readStoredMap () {
  const raw = cache.getEntry(caches.GENERAL, CACHE_KEY)
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
}

function persistMap (map) {
  offlineEpisodes.set({ ...map })
  try {
    cache.setEntry(caches.GENERAL, CACHE_KEY, map)
  } catch {}
}

const PENDING_FILES_KEY = 'shiro-offline-pending-v1'

function readPendingCommitNames () {
  try {
    const raw = globalThis.localStorage?.getItem(PENDING_FILES_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === 'string' && x)) : new Set()
  } catch {
    return new Set()
  }
}

function writePendingCommitNames (set) {
  try {
    if (!set.size) globalThis.localStorage?.removeItem(PENDING_FILES_KEY)
    else globalThis.localStorage?.setItem(PENDING_FILES_KEY, JSON.stringify([...set]))
  } catch {}
}

function markPendingCommit (relPaths) {
  const pending = readPendingCommitNames()
  for (const rel of relPaths) {
    if (typeof rel === 'string' && rel.startsWith(`${OFFLINE_DIR}/`)) {
      pending.add(rel.slice(OFFLINE_DIR.length + 1))
    }
  }
  writePendingCommitNames(pending)
}

function clearPendingCommit (relPaths) {
  const pending = readPendingCommitNames()
  let changed = false
  for (const rel of relPaths) {
    const name = typeof rel === 'string' && rel.startsWith(`${OFFLINE_DIR}/`) ? rel.slice(OFFLINE_DIR.length + 1) : String(rel || '')
    if (name && pending.delete(name)) changed = true
  }
  if (changed) writePendingCommitNames(pending)
}

export function initOfflineCache () {
  if (loaded) return
  loaded = true
  if (!isOfflineCacheSupported()) {
    offlineEpisodes.set({})
    return
  }
  offlineEpisodes.set(readStoredMap())
  // Every time the server's library was read, the server can be reached: what saved episodes still lack is asked for again.
  import('./client.js').then(({ remoteLibraryEpisodes }) => remoteLibraryEpisodes.subscribe((episodes) => {
    completeOfflineEpisodes(episodes).catch((err) => debug('completing saved episodes failed:', err?.message || err))
  })).catch(() => {})
  // Sweep only `.part` files and crash-window pending-commit orphans left behind if the app was killed mid-download;
  // NEVER sweep arbitrary unreferenced files in `ShiroOffline/` because other signed-in/guest profiles share the folder (R9).
  partSweepPromise = loadCapacitorFs().then(async (fsApi) => {
    if (!fsApi?.Filesystem) return
    const { Filesystem, Directory } = fsApi
    try {
      // Ensure the offline directory exists first so fresh installs do not log a noisy native readdir error.
      await Filesystem.mkdir({ path: OFFLINE_DIR, directory: Directory.Data, recursive: true }).catch(() => {})
      const listing = await Filesystem.readdir({ path: OFFLINE_DIR, directory: Directory.Data })
      // Re-read stored metadata right after listing so downloads that completed concurrently are never swept.
      const storedMap = readStoredMap()
      const pendingOrphans = readPendingCommitNames()
      const referencedNames = new Set(offlineFilesOf(storedMap).map((rel) => rel.slice(OFFLINE_DIR.length + 1)))
      const ofOthers = pendingOrphans.size ? await filesOfOtherAccounts() : null
      const clearedPending = []
      for (const entry of listing?.files || []) {
        const name = typeof entry === 'string' ? entry : entry?.name
        if (typeof name !== 'string' || !name) continue
        const isPart = name.endsWith('.part')
        const isPendingOrphan = pendingOrphans.has(name)
        if (!isPart && !isPendingOrphan) continue
        if (referencedNames.has(name)) {
          if (isPendingOrphan) clearedPending.push(name)
          continue
        }
        const isActiveFile = [...activeAborts.keys()].some((epId) => name === epId || name.startsWith(`${epId}.`) || name.startsWith(`${epId}_`))
        if (isActiveFile) continue
        const rel = `${OFFLINE_DIR}/${name}`
        if (!isPart && !ofOthers) continue
        if (!isPart && ofOthers.has(rel)) { // another account's copy
          clearedPending.push(name)
          continue
        }
        if (isSafeOfflineRelPath(rel)) {
          try { await Filesystem.deleteFile({ path: rel, directory: Directory.Data }) } catch {}
          if (isPendingOrphan) clearedPending.push(name)
        }
      }
      if (clearedPending.length) clearPendingCommit(clearedPending)
    } catch {}
    await forgetEpisodesWithoutFile()
  }).catch(() => {})
}

const filesOfOtherAccounts = () => offlineFilesOfOthers(cache.cacheID, { storeName: caches.GENERAL.key, key: CACHE_KEY })

/** Deletes these files, but for the ones another account's list names, or may name: that one would be left with an episode that does not play. */
async function deleteUnlessShared (relPaths, { Filesystem, Directory }) {
  const own = relPaths.filter(isSafeOfflineRelPath)
  if (!own.length) return
  const ofOthers = await filesOfOtherAccounts()
  if (!ofOthers) return
  for (const path of own) {
    if (ofOthers.has(path)) continue
    try { await Filesystem.deleteFile({ path, directory: Directory.Data }) } catch {}
  }
}

/**
 * Takes the episodes out of the list whose video is gone (an older version deleted it for all accounts): they would be played from
 * the phone, and fail, where the PC still has them. Only when the folder was read and the file itself is not found either.
 */
async function forgetEpisodesWithoutFile () {
  const fsApi = await loadCapacitorFs()
  if (!fsApi?.Filesystem) return
  const { Filesystem, Directory } = fsApi
  await withMapLock(async () => {
    const map = readStoredMap()
    if (!Object.keys(map).length) return
    const listing = await Filesystem.readdir({ path: OFFLINE_DIR, directory: Directory.Data }).catch(() => null)
    if (!Array.isArray(listing?.files)) return
    const names = new Set(listing.files.map((entry) => typeof entry === 'string' ? entry : entry?.name))
    let isChanged = false
    for (const [id, rec] of Object.entries(map)) {
      if (!isSafeOfflineRelPath(rec?.relPath) || names.has(rec.relPath.slice(OFFLINE_DIR.length + 1))) continue
      const isThere = await Filesystem.stat({ path: rec.relPath, directory: Directory.Data }).then(() => true, () => false)
      if (isThere) continue
      delete map[id]
      isChanged = true
    }
    if (isChanged) persistMap(map)
  })
}

/** The saved copy, once it is sure that its file is still there. @param {() => any} find looks it up in the list */
export async function playableOfflineEpisode (find) {
  if (!find()) return null
  await partSweepPromise
  await forgetEpisodesWithoutFile().catch(() => {})
  return find()
}

const SERVER_ITEM_RX = /^(px|em)_(?:[0-9a-f]{16}_)?(.+)$/

/** The server's own number in a Plex or Emby episode ID, with or without the server part. */
function serverItemOf (episodeId) {
  const m = SERVER_ITEM_RX.exec(String(episodeId || ''))
  return m ? `${m[1]}_${m[2]}` : ''
}

/**
 * Copies saved before the server was part of a Plex or Emby episode ID, or while it had another address, are put under the ID the
 * server's library has now. Only the record moves, and only for the same item, file name and size; any other copy stays as it is.
 * @param {Array<any>} episodes the library just read from the server
 */
export async function adoptOfflineEpisodes (episodes = []) {
  if (!isOfflineCacheSupported()) return 0
  initOfflineCache()
  const isSameCopy = (rec, ep) => rec?.id && rec.id !== ep.id && !activeAborts.has(rec.id) && serverItemOf(rec.id) === serverItemOf(ep.id) &&
    rec.name === ep.name && (Number(ep.size) > 0 ? Number(rec.size) === Number(ep.size) : Number(rec.anilistId) === Number(ep.anilistId))
  const findMoves = (map) => {
    const records = Object.values(map).filter((rec) => serverItemOf(rec?.id))
    if (!records.length) return []
    return episodes
      .filter((ep) => serverItemOf(ep?.id) && !map[ep.id])
      .map((ep) => ({ ep, rec: records.find((rec) => isSameCopy(rec, ep)) }))
      .filter((move) => move.rec)
  }
  if (!findMoves(readStoredMap()).length) return 0
  return withMapLock(() => {
    const next = readStoredMap()
    const moves = findMoves(next)
    for (const { ep, rec } of moves) {
      delete next[rec.id]
      next[ep.id] = { ...rec, id: ep.id }
    }
    if (moves.length) persistMap(next)
    return moves.length
  })
}

export function getOfflineEpisodeById (episodeId) {
  if (!isOfflineCacheSupported() || !episodeId) return null
  initOfflineCache()
  return offlineEpisodes.value?.[String(episodeId)] || null
}

export function getOfflineEpisode (anilistId, episode) {
  if (!isOfflineCacheSupported()) return null
  initOfflineCache()
  const mId = Number(anilistId)
  const ep = Number(episode)
  if (!Number.isSafeInteger(mId) || mId <= 0 || !Number.isFinite(ep)) return null
  for (const item of Object.values(offlineEpisodes.value || {})) {
    if (Number(item?.anilistId) !== mId) continue
    if (episodeNumber(item?.episode) === ep) return item
    const first = Number(item?.span?.first)
    const last = Number(item?.span?.last)
    if (Number.isFinite(first) && Number.isFinite(last) && ep >= first && ep <= last) return item
  }
  return null
}

function safeAudioExt (extOrName) {
  const raw = String(extOrName || '')
  const m = raw.includes('.') ? raw.slice(raw.lastIndexOf('.') + 1) : raw
  const clean = m.toLowerCase()
  return ALLOWED_AUDIO_EXTS.has(clean) ? clean : 'm4a'
}

function safeExt (name) {
  const match = String(name || '').match(/(\.[a-z0-9]{2,5})$/i)
  const ext = match ? match[1].toLowerCase() : '.mkv'
  return ALLOWED_VIDEO_EXTS.has(ext) ? ext : '.mkv'
}

function safeSubExt (ext) {
  const clean = String(ext || '').replace(/^\./, '').toLowerCase()
  return ALLOWED_SUB_EXTS.has(clean) ? clean : 'ass'
}

async function loadCapacitorFs () {
  try {
    const mod = await import('@capacitor/filesystem')
    return { Filesystem: mod.Filesystem, Directory: mod.Directory, Encoding: mod.Encoding }
  } catch {
    return null
  }
}

function uint8ToBase64 (bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** Which of the server's subtitles or audio tracks a saved file is: `<id>.sub2.ass`, `<id>.aud0.mka`. */
function sidecarIndexOf (relPath) {
  const m = /\.(?:sub|aud)(\d+)\.[a-z0-9]+$/i.exec(String(relPath || ''))
  return m ? Number(m[1]) : -1
}

/** Where the episode's files are asked for, and with what. @param {any} remoteEp @param {any} cfg */
async function serverFor (remoteEp, cfg) {
  let activeBase = cfg.url
  let streamKey = cfg.token
  try {
    const clientMod = await import('./client.js')
    if (typeof clientMod?.getActiveBaseUrl === 'function') {
      activeBase = clientMod.getActiveBaseUrl(cfg) || cfg.url
    }
    streamKey = clientMod?.remoteStreamKey?.(cfg) || cfg.token
  } catch {}
  const safeBase = normalizeServerUrl(activeBase)
  const hasExternalStream = typeof remoteEp.streamUrl === 'string' && /^https?:\/\//i.test(remoteEp.streamUrl)
  return {
    safeBase,
    hasExternalStream,
    reqHeaders: hasExternalStream
      ? ((remoteEp.headers && typeof remoteEp.headers === 'object') ? { ...remoteEp.headers } : {})
      : { authorization: `Bearer ${streamKey}` }
  }
}

/**
 * Downloads an episode's subtitles and external audio tracks to .part files. One that fails ends nothing: it is named in `missing`
 * (`noRoom`: it does not fit in the storage limit, so asking again changes nothing). Throws only when stopped.
 * @param {any} remoteEp
 * @param {{ safeBase: string, reqHeaders: Record<string, string>, controller: AbortController, fsApi: any, parts: Set<string>, roomLeft: number,
 *   wanted?: Array<{ kind: 'sub' | 'aud', index: number }> | null }} o `parts`: the .part files there are now; `wanted`: only these
 * @returns {Promise<{ subs: any[], audio: any[], missing: Array<{ kind: 'sub' | 'aud', index: number, name: string, noRoom?: boolean }> }>}
 */
async function stageSidecars (remoteEp, { safeBase, reqHeaders, controller, fsApi, parts, roomLeft, wanted = null }) {
  const { Filesystem, Directory, Encoding } = fsApi
  const { mediaServerRequestFn } = await import('./client.js').catch(() => ({}))
  remoteEp = await withOwnSubtitles(remoteEp, { requestFn: mediaServerRequestFn })
  const id = String(remoteEp.id)
  const isWanted = (kind, index) => !wanted || wanted.some((w) => w.kind === kind && w.index === index)
  const subs = []
  const audio = []
  const missing = []
  for (const sub of remoteEp.subtitles || []) {
    const subIdx = Number(sub?.index)
    if (!Number.isInteger(subIdx) || subIdx < 0 || subIdx > 255) continue
    if (!isWanted('sub', subIdx)) continue
    const hasSubUrl = typeof sub?.url === 'string' && /^https?:\/\//i.test(sub.url)
    const subUrl = hasSubUrl
      ? sub.url
      : (safeBase && id ? `${safeBase}/remote/v1/stream/${encodeURIComponent(id)}/subtitles/${subIdx}` : '')
    const subHeaders = hasSubUrl
      ? ((sub.headers && typeof sub.headers === 'object') ? { ...sub.headers } : reqHeaders)
      : reqHeaders
    if (!subUrl) continue
    const relSubPath = `${OFFLINE_DIR}/${id}.sub${subIdx}.${safeSubExt(sub.ext)}`
    const partSubPath = `${relSubPath}.part`
    parts.add(partSubPath)
    try {
      let subText = ''
      if (typeof ANDROID?.mediaServerFetch === 'function') {
        const nativeSub = await ANDROID.mediaServerFetch({ url: subUrl, method: 'GET', headers: subHeaders, timeoutMs: 15_000, bytes: true })
        if (!nativeSub?.ok) {
          parts.delete(partSubPath)
          missing.push({ kind: 'sub', index: subIdx, name: sub.name || '' })
          continue
        }
        // Bytes, so that old encodings can be told apart; a text would already have lost their letters.
        subText = typeof nativeSub.base64 === 'string' ? decodeSubtitleBytes(Uint8Array.from(atob(nativeSub.base64), (c) => c.charCodeAt(0))) : (nativeSub.text || '')
      } else {
        const subRes = await fetch(subUrl, { headers: subHeaders, signal: controller.signal })
        if (!subRes.ok) {
          parts.delete(partSubPath)
          missing.push({ kind: 'sub', index: subIdx, name: sub.name || '' })
          continue
        }
        subText = decodeSubtitleBytes(await subRes.arrayBuffer())
      }
      if (controller.signal.aborted) {
        const abortErr = new Error('Offline download cancelled')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      await Filesystem.writeFile({ path: partSubPath, directory: Directory.Data, data: subText, encoding: Encoding.UTF8 })
      subs.push({ index: subIdx, name: sub.name, relPath: relSubPath, partPath: partSubPath })
    } catch (subErr) {
      try { await Filesystem.deleteFile({ path: partSubPath, directory: Directory.Data }) } catch {}
      parts.delete(partSubPath)
      if (subErr?.name === 'AbortError' || controller.signal.aborted) throw subErr
      missing.push({ kind: 'sub', index: subIdx, name: sub.name || '' })
    }
  }

  // External audio tracks alongside the video, so offline playback keeps external dubs.
  let totalAudioBytes = 0
  for (let ai = 0; ai < (remoteEp.audioTracks || []).length; ai++) {
    const aud = remoteEp.audioTracks[ai]
    const audIdx = Number.isInteger(Number(aud?.index)) ? Number(aud.index) : ai
    if (audIdx < 0 || audIdx > 255) continue
    if (!isWanted('aud', audIdx)) continue
    const lacks = (more = {}) => missing.push({ kind: 'aud', index: audIdx, name: aud.label || aud.name || `Audio ${audIdx + 1}`, ...more })
    const hasAudUrl = typeof aud?.url === 'string' && /^https?:\/\//i.test(aud.url)
    const audUrl = hasAudUrl
      ? aud.url
      : (safeBase && id ? `${safeBase}/remote/v1/stream/${encodeURIComponent(id)}/audio/${audIdx}` : '')
    const audHeaders = hasAudUrl
      ? ((aud.headers && typeof aud.headers === 'object') ? { ...aud.headers } : reqHeaders)
      : reqHeaders
    if (!audUrl) continue
    const remainingForAudio = Math.max(0, roomLeft - totalAudioBytes)
    const maxAudioBytes = Math.min(remainingForAudio, 512 * 1024 * 1024)
    if (maxAudioBytes <= 0) {
      lacks({ noRoom: true })
      continue
    }
    const relAudPath = `${OFFLINE_DIR}/${id}.aud${audIdx}.${safeAudioExt(aud.ext || aud.name)}`
    const partAudPath = `${relAudPath}.part`
    const audDlId = `${id}-aud-${audIdx}`
    parts.add(partAudPath)
    let audBytes = 0
    try {
      try { await Filesystem.deleteFile({ path: partAudPath, directory: Directory.Data }) } catch {}
      if (typeof ANDROID?.mediaServerDownloadFile === 'function') {
        const onAudAbort = () => { ANDROID.cancelMediaServerDownload?.(audDlId) }
        controller.signal.addEventListener('abort', onAudAbort, { once: true })
        try {
          const dlAud = await ANDROID.mediaServerDownloadFile({
            url: audUrl,
            headers: audHeaders,
            relativePath: partAudPath,
            downloadId: audDlId,
            maxBytes: maxAudioBytes
          })
          if (controller.signal.aborted || dlAud?.cancelled) {
            const abortErr = new Error('Offline download cancelled')
            abortErr.name = 'AbortError'
            throw abortErr
          }
          const receivedAud = Math.max(0, Number(dlAud?.size) || 0)
          const totalAud = Math.max(0, Number(dlAud?.totalBytes) || 0)
          if (!dlAud?.ok || receivedAud <= 0 || (totalAud > 0 && receivedAud !== totalAud)) {
            try { await Filesystem.deleteFile({ path: partAudPath, directory: Directory.Data }) } catch {}
            parts.delete(partAudPath)
            lacks(/exceed/i.test(String(dlAud?.error || '')) ? { noRoom: true } : {})
            continue
          }
          audBytes = receivedAud
        } finally {
          controller.signal.removeEventListener('abort', onAudAbort)
        }
      } else {
        const audRes = await fetch(audUrl, { headers: audHeaders, signal: controller.signal })
        if (!audRes.ok) {
          parts.delete(partAudPath)
          lacks()
          continue
        }
        const buf = new Uint8Array(await audRes.arrayBuffer())
        if (!buf.byteLength || buf.byteLength > maxAudioBytes) {
          parts.delete(partAudPath)
          lacks(buf.byteLength ? { noRoom: true } : {})
          continue
        }
        await Filesystem.writeFile({ path: partAudPath, directory: Directory.Data, data: uint8ToBase64(buf) })
        audBytes = buf.byteLength
      }
      if (controller.signal.aborted) {
        const abortErr = new Error('Offline download cancelled')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      totalAudioBytes += audBytes
      audio.push({
        index: audIdx,
        name: aud.name || `Audio ${audIdx + 1}`,
        label: aud.label || aud.name || `Audio ${audIdx + 1}`,
        language: aud.language || aud.lang || '',
        size: audBytes,
        relPath: relAudPath,
        partPath: partAudPath
      })
    } catch (audErr) {
      try { await Filesystem.deleteFile({ path: partAudPath, directory: Directory.Data }) } catch {}
      parts.delete(partAudPath)
      if (audErr?.name === 'AbortError' || controller.signal.aborted) throw audErr
      lacks()
    }
  }
  return { subs, audio, missing }
}

/** Puts a downloaded .part file in its place, and says where that is. */
async function putInPlace (staged, { fsApi, priorPaths, pendingRelPaths, parts }) {
  const { Filesystem, Directory } = fsApi
  if (!priorPaths.has(staged.relPath)) {
    pendingRelPaths.push(staged.relPath)
    markPendingCommit([staged.relPath])
  }
  try { await Filesystem.deleteFile({ path: staged.relPath, directory: Directory.Data }) } catch {}
  await Filesystem.rename({ from: staged.partPath, to: staged.relPath, directory: Directory.Data })
  parts.delete(staged.partPath)
  const uriRes = await Filesystem.getUri({ path: staged.relPath, directory: Directory.Data })
  return decodeURIComponent((uriRes?.uri || '').replace(/^file:\/\//, ''))
}
const subRecord = (s, path) => ({ name: s.name, relPath: s.relPath, path })
const audioRecord = (a, path) => ({ name: a.name, label: a.label, language: a.language, size: a.size, relPath: a.relPath, path })

const COMPLETE_FIRST_PAUSE_MS = 60_000
const COMPLETE_LONGEST_PAUSE_MS = 60 * 60_000
/** When each episode's missing parts may be asked for again, and the pause after the next failure. @type {Map<string, { at: number, pauseMs: number }>} */
const completeAgain = new Map()
let completing = null

/**
 * Subtitles and audio that did not come when an episode was saved are asked for again, without loading its video again.
 * @param {Array<any>} episodes the library just read from the server
 */
export function completeOfflineEpisodes (episodes = []) {
  if (!isOfflineCacheSupported() || !Array.isArray(episodes) || !episodes.length) return Promise.resolve(0)
  if (completing) return completing
  completing = (async () => {
    let completed = 0
    const asked = stopCount
    for (const rec of Object.values(readStoredMap())) {
      const wanted = (rec?.missing || []).filter((m) => !m.noRoom)
      const remoteEp = wanted.length ? episodes.find((e) => e?.id === rec.id) : null
      if (!remoteEp || activeAborts.has(rec.id) || Date.now() < (completeAgain.get(rec.id)?.at || 0)) continue
      if (isMeteredCellularConnection() || await isMeteredCellularAsync() || asked !== stopCount) break
      if (await completeOne(rec, remoteEp, wanted)) completed++
    }
    return completed
  })().finally(() => { completing = null })
  return completing
}

async function completeOne (rec, remoteEp, wanted) {
  const { id } = rec
  const cfg = normalizeRemoteServerConfig(settings.value?.remoteServer)
  const fsApi = remoteServerConfigured(cfg) ? await loadCapacitorFs() : null
  if (!fsApi?.Filesystem || activeAborts.has(id)) return false
  const { Filesystem, Directory } = fsApi
  const controller = new AbortController()
  const parts = new Set()
  const pendingRelPaths = []
  let isDone = false
  activeAborts.set(id, controller)
  try {
    const capBytes = Math.max(1, Math.min(100, Number(settings.value?.offlineMaxGb) || 5)) * 1024 ** 3
    const used = Object.values(readStoredMap()).reduce((sum, r) => sum + (Number(r?.size) || 0), 0)
    const got = await stageSidecars(remoteEp, { ...await serverFor(remoteEp, cfg), controller, fsApi, parts, roomLeft: capBytes - used, wanted })
    const replaced = []
    await withMapLock(async () => {
      const next = readStoredMap()
      const now = next[id]
      if (controller.signal.aborted || !now || now.savedAt !== rec.savedAt) return // removed or saved anew meanwhile
      const priorPaths = new Set(offlineFilesOf({ now }))
      const place = { fsApi, priorPaths, pendingRelPaths, parts }
      const subtitles = [...(now.subtitles || [])]
      const audioTracks = [...(now.audioTracks || [])]
      let size = Number(now.size) || 0
      const put = (list, entry) => {
        const at = list.findIndex((old) => sidecarIndexOf(old?.relPath) === sidecarIndexOf(entry.relPath))
        const [old] = at === -1 ? [] : list.splice(at, 1, entry)
        if (!old) list.push(entry)
        else if (old.relPath !== entry.relPath) replaced.push(old.relPath)
        size += (Number(entry.size) || 0) - (Number(old?.size) || 0)
      }
      for (const s of got.subs) put(subtitles, subRecord(s, await putInPlace(s, place)))
      for (const a of got.audio) put(audioTracks, audioRecord(a, await putInPlace(a, place)))
      const isSame = (m, kind, index) => m.kind === kind && m.index === index
      const missing = (now.missing || [])
        .filter((m) => !got.subs.some((s) => isSame(m, 'sub', s.index)) && !got.audio.some((a) => isSame(m, 'aud', a.index)))
        .map((m) => got.missing.find((again) => isSame(m, again.kind, again.index)) || m)
      const { missing: _before, ...kept } = now
      next[id] = { ...kept, size, subtitles, ...(audioTracks.length ? { audioTracks } : {}), ...(missing.length ? { missing } : {}) }
      persistMap(next)
      clearPendingCommit(pendingRelPaths.splice(0))
      isDone = !missing.some((m) => !m.noRoom)
    })
    await deleteUnlessShared(replaced, fsApi)
  } catch (err) {
    debug('the missing parts of a saved episode did not come:', err?.message || err)
  } finally {
    for (const path of parts) {
      try { await Filesystem.deleteFile({ path, directory: Directory.Data }) } catch {}
    }
    if (pendingRelPaths.length) {
      await deleteUnlessShared(pendingRelPaths, fsApi)
      clearPendingCommit(pendingRelPaths)
    }
    if (activeAborts.get(id) === controller) activeAborts.delete(id)
    const pauseMs = controller.signal.aborted ? COMPLETE_LONGEST_PAUSE_MS : completeAgain.get(id)?.pauseMs || COMPLETE_FIRST_PAUSE_MS
    if (isDone) completeAgain.delete(id)
    else completeAgain.set(id, { at: Date.now() + pauseMs, pauseMs: Math.min(pauseMs * 2, COMPLETE_LONGEST_PAUSE_MS) })
  }
  return isDone
}

/** What the viewer is told when an episode was saved without some of its parts. @param {Array<{ name: string, noRoom?: boolean }>} lacking */
function lackingWords (lacking) {
  const names = (list) => list.map((m) => m.name || 'Subtitles').join(', ')
  const later = lacking.filter((m) => !m.noRoom)
  const noRoom = lacking.filter((m) => m.noRoom)
  return [
    later.length ? `Could not be saved: ${names(later)}. Shiro will try again later.` : '',
    noRoom.length ? `No room left for: ${names(noRoom)}.` : ''
  ].filter(Boolean).join(' ')
}

/**
 * Download a saved episode (plus its sidecar subtitles) from the paired remote server into local Android storage.
 * @param {any} remoteEp
 * @param {{ title?: string, autoPrefetch?: boolean, quiet?: boolean }} [meta] `quiet`: nothing is shown, and what there is to tell is
 *   answered as `said`
 */
export async function saveRemoteEpisodeOffline (remoteEp, meta = {}) {
  if (!isOfflineCacheSupported()) {
    return { ok: false, error: 'Offline caching is only available on mobile devices' }
  }
  const id = String(remoteEp?.id || '')
  if (!isValidOfflineEpisodeId(id)) return { ok: false, error: 'Invalid remote episode ID' }
  if (activeAborts.has(id)) return { ok: false, error: 'Already downloading' }
  const asked = stopCount
  if (!meta?.autoPrefetch && !(await confirmCellularMedia({ action: 'download', sizeBytes: Number(remoteEp?.size) || 0 }))) {
    return { ok: false, cancelled: true, error: 'Cancelled on mobile data' }
  }
  initOfflineCache()
  if (partSweepPromise) {
    try { await partSweepPromise } catch {}
  }
  if (activeAborts.has(id)) return { ok: false, error: 'Already downloading' }

  const cfg = normalizeRemoteServerConfig(settings.value?.remoteServer)
  if (!remoteServerConfigured(cfg)) return { ok: false, error: 'Remote server not configured' }

  const fsApi = await loadCapacitorFs()
  if (!fsApi?.Filesystem) return { ok: false, error: 'Android filesystem plugin unavailable' }

  const { safeBase, hasExternalStream, reqHeaders } = await serverFor(remoteEp, cfg)
  const streamUrl = hasExternalStream
    ? remoteEp.streamUrl
    : (safeBase && id ? `${safeBase}/remote/v1/stream/${encodeURIComponent(id)}` : '')
  if (!streamUrl) return { ok: false, error: 'Invalid stream URL' }

  const maxGb = Math.max(1, Math.min(100, Number(settings.value?.offlineMaxGb) || 5))
  const capBytes = maxGb * 1024 * 1024 * 1024
  const expectedBytes = Number(remoteEp.size) || 0
  if (expectedBytes > capBytes) {
    const msg = `This episode is larger than your offline storage limit (${maxGb} GB). Increase the limit in Settings to save it.`
    if (!meta.autoPrefetch && !meta.quiet) toast.warning('Episode is too large to save', { description: msg })
    return { ok: false, error: msg, ...(meta.quiet ? { said: msg } : {}) }
  }
  const existingMap = readStoredMap()
  const existingBytes = Object.values(existingMap)
    .filter((r) => r?.id && r.id !== id)
    .reduce((sum, r) => sum + (Number(r?.size) || 0), 0)
  const existingAutoBytes = Object.values(existingMap)
    .filter((r) => r?.id && r.id !== id && r.autoPrefetched === true)
    .reduce((sum, r) => sum + (Number(r?.size) || 0), 0)
  const liveDownloads = offlineDownloads.value || {}
  let inFlightBytes = 0
  for (const [dlId, exp] of inFlightExpectedBytes.entries()) {
    if (dlId === id) continue
    inFlightBytes += Math.max(Number(exp) || 0, Number(liveDownloads[dlId]?.receivedBytes) || 0)
  }
  const nonAutoLockedBytes = (existingBytes - existingAutoBytes) + inFlightBytes
  const remainingBudgetBytes = Math.max(0, capBytes - nonAutoLockedBytes)
  if (nonAutoLockedBytes >= capBytes || (expectedBytes > 0 && nonAutoLockedBytes + expectedBytes > capBytes)) {
    if (meta.autoPrefetch) return { ok: false, error: 'Offline storage limit reached' }
    const msg = `Offline storage limit (${maxGb} GB) is full. Increase the limit in Settings or remove an older saved episode first.`
    if (!meta.quiet) toast.warning('Offline storage full', { description: msg })
    return { ok: false, error: msg, ...(meta.quiet ? { said: msg } : {}) }
  }

  const { Filesystem, Directory } = fsApi
  const relVideoPath = `${OFFLINE_DIR}/${id}${safeExt(remoteEp.name)}`
  const partVideoPath = `${relVideoPath}.part`
  const controller = new AbortController()
  if (activeAborts.has(id)) return { ok: false, error: 'Already downloading' }
  if (asked !== stopCount) return { ok: false, cancelled: true, error: 'Offline download cancelled' }
  const displayName = String(meta.title || remoteEp.name || `Episode ${remoteEp.episode ?? ''}`).trim()
  activeAborts.set(id, controller)
  inFlightExpectedBytes.set(id, expectedBytes)
  offlineDownloads.update((m) => ({
    ...m,
    [id]: {
      id,
      anilistId: Number(remoteEp.anilistId) || null,
      episode: remoteEp.episode != null ? Number(remoteEp.episode) : null,
      name: displayName,
      title: meta.title || '',
      progress: 0,
      receivedBytes: 0,
      totalBytes: expectedBytes
    }
  }))

  const savedSubs = []
  const savedAudio = []
  const stagedSubs = []
  const stagedAudio = []
  const sidecarParts = new Set()
  const pendingRelPaths = []
  const priorRecord = readStoredMap()[id] || null
  const priorPaths = new Set([
    priorRecord?.relPath,
    ...(Array.isArray(priorRecord?.subtitles) ? priorRecord.subtitles.map((s) => s?.relPath) : []),
    ...(Array.isArray(priorRecord?.audioTracks) ? priorRecord.audioTracks.map((a) => a?.relPath) : [])
  ].filter(Boolean))
  let renamed = false
  try {
    try {
      await Filesystem.mkdir({ path: OFFLINE_DIR, directory: Directory.Data, recursive: true })
    } catch {}
    // Remove any leftover partial temp file
    try {
      await Filesystem.deleteFile({ path: partVideoPath, directory: Directory.Data })
    } catch {}

    let receivedBytes = 0
    let totalBytes = expectedBytes || 0
    const useNativeDownload = typeof ANDROID?.mediaServerDownloadFile === 'function'
    if (useNativeDownload) {
      const unsubProgress = ANDROID.onMediaServerDownloadProgress?.((ev) => {
        if (!ev || ev.downloadId !== id) return
        const rec = Number(ev.receivedBytes) || 0
        const tot = Number(ev.totalBytes) || totalBytes || 0
        offlineDownloads.update((m) => ({
          ...m,
          [id]: {
            id,
            anilistId: Number(remoteEp.anilistId) || null,
            episode: remoteEp.episode != null ? Number(remoteEp.episode) : null,
            name: displayName,
            title: meta.title || '',
            progress: tot > 0 ? Math.min(1, rec / tot) : 0,
            receivedBytes: rec,
            totalBytes: tot
          }
        }))
      })
      const onAbort = () => { ANDROID.cancelMediaServerDownload?.(id) }
      controller.signal.addEventListener('abort', onAbort, { once: true })
      try {
        const dl = await ANDROID.mediaServerDownloadFile({
          url: streamUrl,
          headers: reqHeaders,
          relativePath: partVideoPath,
          downloadId: id,
          maxBytes: remainingBudgetBytes
        })
        if (controller.signal.aborted || dl?.cancelled) {
          const abortErr = new Error('Offline download cancelled')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        if (!dl?.ok) throw new Error(dl?.error || 'Offline download failed')
        receivedBytes = Number(dl.size) || 0
        totalBytes = Number(dl.totalBytes) || receivedBytes
      } finally {
        controller.signal.removeEventListener('abort', onAbort)
        unsubProgress?.()
      }
    } else {
      const res = await fetch(streamUrl, {
        headers: reqHeaders,
        signal: controller.signal
      })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)

      totalBytes = Number(res.headers.get('content-length')) || expectedBytes || 0
      if (totalBytes > remainingBudgetBytes) {
        try { controller.abort() } catch {}
        throw new Error(`Episode exceeds the remaining ${maxGb} GB offline cache limit`)
      }
      if (totalBytes > 0 && inFlightExpectedBytes.get(id) < totalBytes) {
        inFlightExpectedBytes.set(id, totalBytes)
      }
      const reader = res.body.getReader()
      let firstWrite = true
      let buffer = new Uint8Array(0)
      const FLUSH_BYTES = 1024 * 1024 // 1 MiB chunks keep JS memory flat on Android

      const flushChunk = async (chunkBytes) => {
        if (!chunkBytes.byteLength) return
        const b64 = uint8ToBase64(chunkBytes)
        if (firstWrite) {
          await Filesystem.writeFile({ path: partVideoPath, directory: Directory.Data, data: b64 })
          firstWrite = false
        } else {
          await Filesystem.appendFile({ path: partVideoPath, directory: Directory.Data, data: b64 })
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || !value.byteLength) continue
        receivedBytes += value.byteLength
        if (receivedBytes > remainingBudgetBytes) {
          try { await reader.cancel() } catch {}
          throw new Error(`Download exceeded the ${maxGb} GB offline cache limit`)
        }
        const combined = new Uint8Array(buffer.byteLength + value.byteLength)
        combined.set(buffer, 0)
        combined.set(value, buffer.byteLength)
        buffer = combined
        if (buffer.byteLength >= FLUSH_BYTES) {
          const toWrite = buffer
          buffer = new Uint8Array(0)
          await flushChunk(toWrite)
        }
        offlineDownloads.update((m) => ({
          ...m,
          [id]: {
            id,
            anilistId: Number(remoteEp.anilistId) || null,
            episode: remoteEp.episode != null ? Number(remoteEp.episode) : null,
            name: displayName,
            title: meta.title || '',
            progress: totalBytes > 0 ? Math.min(1, receivedBytes / totalBytes) : 0,
            receivedBytes,
            totalBytes
          }
        }))
      }
      if (buffer.byteLength) await flushChunk(buffer)
    }

    if (controller.signal.aborted) {
      const abortErr = new Error('Offline download cancelled')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    if (receivedBytes <= 0 || (totalBytes > 0 && receivedBytes !== totalBytes)) {
      throw new Error('Incomplete download')
    }

    // To .part files before swapping anything live, so cancel/overCap preserves any prior copy.
    const sidecars = await stageSidecars(remoteEp, {
      safeBase,
      reqHeaders,
      controller,
      fsApi,
      parts: sidecarParts,
      roomLeft: capBytes - (nonAutoLockedBytes + (receivedBytes || totalBytes))
    })
    stagedSubs.push(...sidecars.subs)
    stagedAudio.push(...sidecars.audio)
    // What did not come this time but was saved before stays.
    const keptSubs = (priorRecord?.subtitles || []).filter((s) => sidecars.missing.some((m) => m.kind === 'sub' && m.index === sidecarIndexOf(s?.relPath)))
    const keptAudio = (priorRecord?.audioTracks || []).filter((a) => sidecars.missing.some((m) => m.kind === 'aud' && m.index === sidecarIndexOf(a?.relPath)))
    const lacking = sidecars.missing.filter((m) => ![...(m.kind === 'sub' ? keptSubs : keptAudio)].some((kept) => m.index === sidecarIndexOf(kept.relPath)))
    const totalAudioBytes = [...stagedAudio, ...keptAudio].reduce((sum, a) => sum + (Number(a.size) || 0), 0)

    if (controller.signal.aborted) {
      const abortErr = new Error('Offline download cancelled')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    const finalTotalSize = (receivedBytes || totalBytes) + totalAudioBytes
    let record = null
    let persisted = false
    let overCap = false
    await withMapLock(async () => {
      if (controller.signal.aborted) return
      const next = readStoredMap()
      const finalNonAuto = Object.values(next)
        .filter((r) => r?.id && r.id !== id && r.autoPrefetched !== true)
        .reduce((sum, r) => sum + (Number(r?.size) || 0), 0)
      if (finalNonAuto + finalTotalSize > capBytes) {
        overCap = true
        return
      }
      // Validate storage cap BEFORE swapping any .part files over live video/sidecars.
      if (!priorPaths.has(relVideoPath)) {
        pendingRelPaths.push(relVideoPath)
        markPendingCommit([relVideoPath])
      }
      try { await Filesystem.deleteFile({ path: relVideoPath, directory: Directory.Data }) } catch {}
      await Filesystem.rename({ from: partVideoPath, to: relVideoPath, directory: Directory.Data })
      renamed = true

      const uriRes = await Filesystem.getUri({ path: relVideoPath, directory: Directory.Data })
      const localUri = uriRes?.uri || ''
      const localPath = localUri.startsWith('file://') ? decodeURIComponent(localUri.replace(/^file:\/\//, '')) : localUri

      const place = { fsApi, priorPaths, pendingRelPaths, parts: sidecarParts }
      savedSubs.push(...keptSubs)
      for (const s of stagedSubs) savedSubs.push(subRecord(s, await putInPlace(s, place)))
      savedAudio.push(...keptAudio)
      for (const a of stagedAudio) savedAudio.push(audioRecord(a, await putInPlace(a, place)))

      record = {
        id,
        anilistId: Number(remoteEp.anilistId) || null,
        episode: remoteEp.episode != null ? Number(remoteEp.episode) : null,
        ...(remoteEp.span && Number.isFinite(Number(remoteEp.span.first)) && Number.isFinite(Number(remoteEp.span.last))
          ? { span: { first: Number(remoteEp.span.first), last: Number(remoteEp.span.last) } }
          : {}),
        name: remoteEp.name || `Episode ${remoteEp.episode}`,
        title: meta.title || '',
        size: finalTotalSize,
        relPath: relVideoPath,
        localPath,
        subtitles: savedSubs,
        ...(savedAudio.length ? { audioTracks: savedAudio } : {}),
        ...(sidecars.missing.length ? { missing: sidecars.missing } : {}),
        autoPrefetched: Boolean(meta.autoPrefetch),
        savedAt: Date.now()
      }
      next[id] = record
      persistMap(next)
      persisted = true
    })
    if (overCap) {
      throw new Error(`Offline storage limit (${maxGb} GB) is full. Increase the limit in Settings or remove an older saved episode first.`)
    }
    if (!persisted) {
      const abortErr = new Error('Offline download cancelled')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    clearPendingCommit(pendingRelPaths)
    // Remove superseded prior video/sidecar files ONLY after `persistMap(next)` succeeded.
    const nextPaths = new Set([
      relVideoPath,
      ...savedSubs.map((s) => s?.relPath),
      ...savedAudio.map((a) => a?.relPath)
    ].filter(Boolean))
    await deleteUnlessShared([...priorPaths].filter((oldRel) => !nextPaths.has(oldRel)), fsApi)
    // Only prune older auto-prefetched copies to stay within the storage cap; never silently delete
    // hand-saved episodes the viewer explicitly requested (R9).
    await enforceOfflineStorageCap(id, { autoOnly: true })
    completeAgain.delete(id)
    if (!meta.autoPrefetch && !meta.quiet) {
      if (lacking.length) toast.warning('Saved without some parts', { description: `${record.title || record.name} · ${lackingWords(lacking)}`, duration: 12_000 })
      else toast.success('Saved for offline viewing', { description: record.title || record.name })
    }
    return { ok: true, record, ...(meta.quiet && lacking.length ? { said: lackingWords(lacking) } : {}) }
  } catch (err) {
    if (activeAborts.get(id) === controller) {
      try { await Filesystem.deleteFile({ path: partVideoPath, directory: Directory.Data }) } catch {}
      await deleteUnlessShared([...(renamed ? [relVideoPath] : []), ...savedSubs.map((s) => s.relPath), ...savedAudio.map((a) => a.relPath)]
        .filter((rel) => !priorPaths.has(rel)), fsApi)
      for (const p of sidecarParts) {
        if (isSafeOfflineRelPath(p)) {
          try { await Filesystem.deleteFile({ path: p, directory: Directory.Data }) } catch {}
        }
      }
      if (pendingRelPaths.length) clearPendingCommit(pendingRelPaths)
    }
    const aborted = err?.name === 'AbortError' || controller.signal.aborted
    const rawMsg = String(err?.message || err || '').trim()
    const plainMsg = /abort|timeout|timed out/i.test(rawMsg)
      ? 'Could not reach the server in time.'
      : (!rawMsg || /fetch failed|failed to fetch|econnrefused|enotfound|ehostunreach|enetunreach|econnreset|socket|connectexception|unknownhostexception|ioexception|ssl|tls/i.test(rawMsg)
          ? 'Could not download from the server. Check your connection and try again.'
          : rawMsg)
    if (!aborted && !meta.autoPrefetch) {
      debug('saveRemoteEpisodeOffline failed:', err)
      if (!meta.quiet) toast.error('Offline save failed', { description: plainMsg })
    } else if (!aborted) {
      debug('smartPrefetchNextEpisodes skipped/failed quietly:', err?.message || err)
    }
    return { ok: false, ...(aborted ? { cancelled: true } : meta.quiet ? { said: plainMsg } : {}), error: plainMsg }
  } finally {
    if (activeAborts.get(id) === controller) {
      activeAborts.delete(id)
      inFlightExpectedBytes.delete(id)
      offlineDownloads.update((m) => {
        const copy = { ...m }
        delete copy[id]
        return copy
      })
    }
  }
}

export function cancelOfflineDownload (episodeId) {
  const ctrl = activeAborts.get(String(episodeId || ''))
  if (ctrl) ctrl.abort()
}

export function cancelAllOfflineDownloads () {
  stopCount++
  for (const ctrl of activeAborts.values()) {
    try { ctrl.abort() } catch {}
  }
}

/**
 * Enforce the phone offline storage cap (`settings.offlineMaxGb`) by pruning the oldest saved
 * episodes (never deleting `protectId`) until total size fits under the cap.
 * @param {string} [protectId]
 */
async function deleteRecordFiles (rec) {
  if (!rec) return
  const fsApi = await loadCapacitorFs()
  if (!fsApi?.Filesystem) return
  await deleteUnlessShared(offlineFilesOf({ rec }), fsApi)
}

export async function enforceOfflineStorageCap (protectId = '', { autoOnly = false } = {}) {
  if (!isOfflineCacheSupported()) return 0
  const maxGb = Math.max(1, Math.min(100, Number(settings.value?.offlineMaxGb) || 5))
  const capBytes = maxGb * 1024 * 1024 * 1024
  return withMapLock(async () => {
    const map = readStoredMap()
    const list = Object.values(map).sort((a, b) => (Number(a?.savedAt) || 0) - (Number(b?.savedAt) || 0))
    let total = list.reduce((sum, r) => sum + (Number(r?.size) || 0), 0)
    let removed = 0
    for (const rec of list) {
      if (total <= capBytes) break
      if (!rec?.id || rec.id === protectId) continue
      if (autoOnly && rec.autoPrefetched !== true) continue
      await deleteRecordFiles(rec)
      delete map[rec.id]
      total -= Number(rec.size) || 0
      removed++
    }
    if (removed > 0) persistMap(map)
    return removed
  })
}

export async function clearAllOfflineEpisodes () {
  cancelAllOfflineDownloads()
  const ids = Object.keys(readStoredMap())
  let removed = 0
  for (const id of ids) {
    if (await removeOfflineEpisode(id)) removed++
  }
  return removed
}

export async function removeOfflineEpisode (episodeId) {
  const id = String(episodeId || '')
  if (!id) return false
  cancelOfflineDownload(id)
  return withMapLock(async () => {
    const latest = readStoredMap()
    const rec = latest[id]
    if (!rec) return false
    await deleteRecordFiles(rec)
    delete latest[id]
    persistMap(latest)
    return true
  })
}

/**
 * Auto-delete local offline copy once an episode was watched when `autoDeleteOfflineWatched` is explicitly enabled.
 * @param {number} anilistId @param {number} episode @param {string} [playing] the file that is playing: a copy in use stays
 */
export async function cleanupWatchedOfflineEpisode (anilistId, episode, playing = '') {
  if (!isOfflineCacheSupported() || settings.value?.autoDeleteOfflineWatched !== true) return false
  const hit = getOfflineEpisode(anilistId, episode)
  if (!hit?.id || (playing && hit.localPath === playing)) return false
  const spanLast = Number(hit?.span?.last)
  if (Number.isFinite(spanLast) && spanLast > 0 && Number(episode) < spanLast) return false
  return removeOfflineEpisode(hit.id)
}

/** True when the browser/Android WebView reports a cellular or save-data metered connection. */
export function isMeteredCellularConnection () {
  try {
    const conn = navigator?.connection || navigator?.mozConnection || navigator?.webkitConnection
    if (!conn) return false
    if (conn.saveData) return true
    if (conn.type === 'cellular') return true
  } catch {}
  return false
}

/**
 * Smart Wi-Fi Next-Episode Pre-Fetch for mobile phones/tablets (strictly disabled on TV per R528).
 * Quietly caches the next `maxCount` unwatched episodes for `anilistId` that are already saved
 * on the connected remote server so commutes/flights are ready automatically.
 *
 * @param {{ anilistId: number, afterEpisode: number, episodes: Array<any>, title?: string, maxCount?: number }} opts
 */
export async function smartPrefetchNextEpisodes ({ anilistId, afterEpisode, episodes = [], title = '', maxCount = 2 } = {}) {
  if (!isOfflineCacheSupported()) return { ok: false, queued: 0, reason: 'not-mobile' }
  const asked = stopCount
  if (!settings.value?.smartPrefetchOffline) return { ok: false, queued: 0, reason: 'disabled' }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, queued: 0, reason: 'offline' }
  if (isMeteredCellularConnection() || await isMeteredCellularAsync()) return { ok: false, queued: 0, reason: 'cellular' }
  try {
    const clientMod = await import('./client.js')
    const st = clientMod?.remoteServerState?.value?.status
    if (st && st !== 'connected') return { ok: false, queued: 0, reason: `server-${st}` }
  } catch {}

  const mId = Number(anilistId)
  const ep = Number(afterEpisode)
  const limit = Math.max(1, Math.min(5, Number(maxCount || settings.value?.smartPrefetchCount) || 2))
  if (!Number.isSafeInteger(mId) || mId <= 0 || !Number.isFinite(ep)) return { ok: false, queued: 0 }

  initOfflineCache()
  const candidates = (Array.isArray(episodes) ? episodes : [])
    .filter((e) => Number(e?.anilistId) === mId && Number(e?.episode) > ep)
    .sort((a, b) => (Number(a.episode) || 0) - (Number(b.episode) || 0))
    .filter((e) => !getOfflineEpisodeById(e.id) && !activeAborts.has(String(e.id)))
    .slice(0, limit)

  let queued = 0
  for (const item of candidates) {
    if (isMeteredCellularConnection() || await isMeteredCellularAsync() || asked !== stopCount) break
    const res = await saveRemoteEpisodeOffline(item, { title, autoPrefetch: true })
    if (res?.ok) queued++
    else if (res?.cancelled) break // stopped by the viewer: the rest is not started either
  }
  return { ok: true, queued }
}
