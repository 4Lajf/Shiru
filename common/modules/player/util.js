import { ELECTRON, MPV } from '@/modules/bridge.js'
import { SUPPORTS } from '@/modules/support.js'
import { settings } from '@/modules/settings.js'
import { capitalize } from '@/modules/util.js'
import { toast } from 'svelte-sonner'

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
  } catch {
    return null
  }
})()

// a language code (eng, ja, pt-BR) as its English name; free text (from a file name) as written; unknown codes as ''
export function languageName (language) {
  const value = String(language ?? '').trim()
  if (!value || /^(und|unk)$/i.test(value)) return ''
  if (!/^[a-z]{2,3}([-_][a-z0-9]{2,8})*$/i.test(value)) return value
  try {
    return languageNames?.of(value.replace(/_/g, '-')) || ''
  } catch {
    return ''
  }
}

// the name a track shows: its language, else its own label, else its place in the list
export function trackLabel (language, name, position) {
  const lang = languageName(language)
  const own = name ? capitalize(String(name)) : ''
  if (lang) return own && own.toLowerCase() !== lang.toLowerCase() ? `${lang} (${own})` : lang
  return own || `Track ${position}`
}

// menu items are keyed by label, so two tracks that would read the same also get their place in the list
export function trackLabelAt (tracks, index, languageKey, nameKey) {
  const labelOf = (track, i) => trackLabel(track?.[languageKey], track?.[nameKey], i + 1)
  const label = labelOf(tracks[index], index)
  return tracks.some((track, i) => i !== index && labelOf(track, i) === label) ? `${label} (Track ${index + 1})` : label
}

function buildScreenshotFilename (meta = {}) {
  const rawTitle = String(meta?.title || 'Shiro').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 60) || 'Shiro'
  const epPart = meta?.episode != null && meta.episode !== '' ? ` - Ep${String(meta.episode).padStart(2, '0')}` : ''
  const sec = Math.max(0, Math.floor(Number(meta?.timeSec) || 0))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  const timePart = sec > 0 ? ` - ${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s` : ''
  const cleanPart = meta?.includeSubs === false ? ' (clean)' : ''
  return `${rawTitle}${epPart}${timePart}${cleanPart}.png`
}

/**
 * Capture a native full-resolution screenshot via `libmpv`:
 * - On Desktop: saves to the configured Screenshots folder (when enabled) and copies to clipboard.
 * - On Android TV / Phone paired to a Shiro PC: uploads the PNG directly to the PC's Screenshots folder.
 * @param {import('./engine.js').BasePlayerEngine | null} engine
 * @param {{ includeSubs?: boolean, title?: string, episode?: number | string | null, timeSec?: number, sendToPc?: boolean }} [opts]
 */
export async function screenshot (engine, opts = {}) {
  if (!engine?.ready) {
    toast.error('Screenshot failed')
    return { ok: false }
  }
  const includeSubs = opts.includeSubs !== undefined
    ? Boolean(opts.includeSubs)
    : (settings.value?.screenshotIncludeSubs !== false)
  const filename = buildScreenshotFilename({
    title: opts.title,
    episode: opts.episode,
    timeSec: opts.timeSec,
    includeSubs
  })
  try {
    let bytes = await engine.screenshot({ includeSubs })
    if (!bytes?.byteLength) {
      // Fallback for synthetic/mock canvas engines: capture directly from the DOM canvas.
      const canvas = engine.getCanvas?.()
      if (canvas && typeof canvas.toBlob === 'function') {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        if (blob) bytes = new Uint8Array(await blob.arrayBuffer())
      }
    }
    if (!bytes?.byteLength) throw new Error('empty frame')

    // On Android / TV / webOS (or when explicitly requested), send directly to paired Shiro PC server.
    const isTvPlatform = SUPPORTS.isTV || SUPPORTS.isWebOS
    if (SUPPORTS.isAndroid || isTvPlatform || opts.sendToPc) {
      const [{ remoteServerEnabled, uploadScreenshotToRemote }, { isShiroCompanionMode }] = await Promise.all([
        import('@/modules/remoteServer/client.js'),
        import('@/modules/remoteServer/protocol.js')
      ])
      if (remoteServerEnabled.value && isShiroCompanionMode(settings.value?.remoteServer?.mode)) {
        const up = await uploadScreenshotToRemote({ bytes, filename })
        if (up?.ok) {
          toast.success('Screenshot saved to PC', {
            description: `${up.filename || filename}${includeSubs ? '' : ' (no subtitles)'}`,
            duration: 5_000
          })
          return { ok: true, remote: true, filename: up.filename || filename }
        }
        if (isTvPlatform) {
          toast.error('Could not send screenshot to PC', { description: up?.error || 'Check that your PC is online.' })
          return { ok: false, error: up?.error }
        }
      }
    }

    let savedDisk = null
    const isForDisk = !isTvPlatform && (SUPPORTS.isAndroid || settings.value?.screenshotSaveToDisk !== false) && typeof MPV.saveScreenshot === 'function'
    if (isForDisk) {
      const res = await MPV.saveScreenshot({
        bytes,
        filename,
        folder: settings.value?.screenshotFolder || ''
      }).catch(() => null)
      if (res?.ok) savedDisk = res
    }

    let copiedClipboard = false
    const blob = new Blob([bytes], { type: 'image/png' })
    if (!isTvPlatform && 'clipboard' in navigator && typeof ClipboardItem !== 'undefined') {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
        copiedClipboard = true
      } catch {}
    }

    if (savedDisk?.isOtherFolder) {
      toast.warning('Saved in fallback folder', { description: savedDisk.path, duration: 10_000 })
      return { ok: true, path: savedDisk.path, copiedClipboard }
    }
    if (savedDisk && copiedClipboard) {
      toast.success('Screenshot saved', { description: savedDisk.filename })
      return { ok: true, path: savedDisk.path, copiedClipboard: true }
    }
    if (savedDisk) {
      toast.success('Screenshot saved', { description: savedDisk.filename || savedDisk.path })
      return { ok: true, path: savedDisk.path }
    }
    if (copiedClipboard && isForDisk) {
      toast.warning('Screenshot copied only', { description: 'Could not save to folder.', duration: 10_000 })
      return { ok: true, copiedClipboard: true }
    }
    if (copiedClipboard) {
      toast.success('Screenshot copied', includeSubs ? undefined : { description: 'Without subtitles' })
      return { ok: true, copiedClipboard: true }
    }
    if (SUPPORTS.isAndroid || isTvPlatform) {
      toast.error('Screenshot failed', {
        description: isTvPlatform
          ? 'Pair with a Shiro PC to save TV screenshots.'
          : 'Could not save screenshot to Pictures/Shiro on this device.'
      })
      return { ok: false }
    }
    // Fallback download in desktop/web without folder save or clipboard image API
    try {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 4_000)
      toast.success('Screenshot downloaded', { description: filename })
      return { ok: true, downloaded: true }
    } catch {
      toast.error('Screenshot failed', { description: 'Could not save screenshot on this device.' })
      return { ok: false }
    }
  } catch (error) {
    console.debug('Screenshot failed', error)
    toast.error('Screenshot failed')
    return { ok: false }
  }
}

export function updateDiscordRPC (np, browsing, { hidden, safeduration, targetTime, paused, syncplay }) {
  if ((!np || Object.keys(np).length === 0) && !browsing) return
  if (hidden) {
    ELECTRON.clearPresence()
    return
  }
  let activity
  if (!browsing) {
    const sp = syncplay?.connected ? syncplay : null
    const details = np.title || undefined
    const timeLeft = safeduration - targetTime
    const timestamps = !paused ? {
      start: Date.now() - (targetTime > 0 ? targetTime * 1_000 : 0),
      end: Date.now() + timeLeft * 1_000
    } : undefined
    activity = {
      details,
      state: (details && (np.media?.format === 'MOVIE' && (np.media?.episodes ?? 0) <= 1 ? 'The Movie' : (np.episode ? 'Episode: ' + np.episode + (np.media?.episodes ? ' of ' + np.media.episodes : '') : 'Watching'))),
      timestamps,
      party: {
        size: (np.episode && np.media?.episodes && [np.episode, np.media.episodes]) || undefined
      },
      assets: {
        large_text: np.title,
        large_image: np.thumbnail,
        small_image: !paused ? 'playing' : 'paused',
        small_text: !paused ? 'Playing' : 'Paused'
      },
      instance: true,
      type: 3
    }
    // cannot have buttons and secrets at once
    if (sp?.room) {
      const roomKey = String(sp.room).slice(0, 128)
      activity.secrets = {
        join: roomKey,
        match: roomKey + 'm'
      }
      activity.party.id = roomKey + 'p'
      activity.state = (activity.state ? activity.state + ' · ' : '') + `Syncplay: ${sp.room}`
    } else {
      activity.buttons = [
        ...(np.media?.id ? [{
          label: 'Watch on Shiro',
          url: `shiro://anime/${np.media.id}`
        }] : []),
        {
          label: 'Download Shiro',
          url: 'https://github.com/4Lajf/Shiro/releases/latest'
        }
      ]
    }
  } else {
    activity = {
      timestamps: { start: Date.now() },
      details: 'Watching anime',
      state: 'Browsing',
      assets: {
        large_image: 'icon',
        large_text: 'https://github.com/4Lajf/Shiro',
        small_image: 'searching',
        small_text: 'Browsing anime on Shiro',
      },
      buttons: [
        {
          label: 'Download Shiro',
          url: 'https://github.com/4Lajf/Shiro/releases/latest'
        }
      ],
      instance: true,
      type: 3
    }
  }
  ELECTRON.setPresence({ activity })
}
