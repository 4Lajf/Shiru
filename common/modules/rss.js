import { getRandomInt, DOMPARSER, base32toHex, bytesToBase64, isValidNumber } from '@/modules/util.js'
import { settings } from '@/modules/settings.js'
import { status } from '@/modules/networking.js'
import { cache, caches } from '@/modules/cache.js'
import { toast } from 'svelte-sonner'
import { add } from '@/modules/torrent.js'
import { getEpisodeMetadataForMedia, isSubbedProgress } from '@/modules/anime/anime.js'
import { shouldHideChineseAnime } from '@/modules/anime/chineseFilter.js'
import { isHiddenByAdult } from '@/modules/anime/adultContent.js'
import AnimeResolver from '@/modules/anime/animeresolver.js'
import { anilistClient } from '@/modules/providers/anilist/anilist.js'
import { queueNotification } from '@/modules/notification/manager.js'
import { malDubs } from '@/modules/anime/animedubs.js'
import { episodesList } from '@/modules/episodes.js'
import { getId } from '@/modules/anime/animehash.js'
import Debug from 'debug'
const debug = Debug('ui:rss')

export function parseRSSNodes (nodes) {
  return nodes.map(item => {
    const pubDate = item.querySelector('pubDate')?.textContent
    const torrentLink = item.querySelector('enclosure')?.attributes.url.value || item.querySelector('link')?.textContent || '?'
    const title = item.querySelector('title')?.textContent || '?'
    let tracker = torrentLink?.includes(atob('bnlhYQ==')) ? encodeURIComponent(atob('aHR0cDovL255YWEudHJhY2tlci53Zjo3Nzc3L2Fubm91bmNl')) : torrentLink?.includes(atob('c3VrZWJlaQ==')) ? encodeURIComponent(atob('aHR0cDovL3N1a2ViZWkudHJhY2tlci53Zjo4ODg4L2Fubm91bmNl')) : ''
    let infoHash = item.querySelector('infoHash')?.textContent
    if (!infoHash) {
      try {
        const match = torrentLink.match(/\b([a-fA-F0-9]{40}|[A-Z2-7]{32})\b/)
        if (match) {
          let foundHash = match[1].toLowerCase()
          if (foundHash.length === 32) infoHash = base32toHex(foundHash)
          else infoHash = foundHash
        }
      } catch (e) {}
    }
    const magnetLink = torrentLink?.toLowerCase().endsWith('.torrent') && infoHash ? `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}${tracker ? `&tr=${tracker}` : ''}` : ''
    return {
      title,
      link: magnetLink || torrentLink || '?',
      ...(infoHash ? { hash: infoHash } : {}),
      seeders: item.querySelector('seeders')?.textContent ?? '?',
      leechers: item.querySelector('leechers')?.textContent ?? '?',
      downloads: item.querySelector('downloads')?.textContent ?? '?',
      size: item.querySelector('size')?.textContent ?? '?',
      date: pubDate && new Date(pubDate)
    }
  })
}

/**
 * Whether a host answered with a feed. One with no entries is a feed; a web page sent in its place (a maintenance page, a hotel's sign-in)
 * is not, and the browser's reader makes an empty document of it without an error.
 * @param {Document} content
 */
function isFeed (content) {
  if (content?.querySelector('item')) return true
  return /^(rss|rdf|feed)$/i.test(content?.documentElement?.localName || '') && !content.querySelector('parsererror')
}

export async function getRSSContent (url) {
  if (!url?.trim()) return null
  let res = {}
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  } catch (e) {
    if (!res || res.status !== 404) throw e
  }
  if (!res.ok) {
    debug(`Failed to fetch RSS feed: ${res.statusText}`)
    throw new Error(res.statusText)
  }
  const content = DOMPARSER(await res.text(), 'text/xml')
  if (!isFeed(content)) throw new Error('The address did not answer with a feed.')
  return content
}

/** The name a feed's stored answers go by. `btoa` refuses an address with letters past Latin ("?q=葬送のフリーレン"). @param {string} url */
function feedKey (url) {
  try {
    return btoa(url)
  } catch {
    return bytesToBase64(new TextEncoder().encode(url))
  }
}

class RSSMediaManager {
  constructor () {
    this.resultMap = {}
  }

  getMediaForRSS (page, perPage, url, ignoreErrors = false, ignoreChanged = false, prefetched = null, { homeRow = false } = {}) {
    const res = this._getMediaForRSS(page, perPage, url, ignoreChanged, prefetched, homeRow)
    if (!ignoreErrors) {
      res.catch(error => {
        if (!status.value.match(/offline/i)) {
          toast.error('Home feed failed to load', {
            description: error.message || 'Try again in a moment.'
          })
        }
        debug('Failed to load media for home feed', error.stack)
      })
    }
    const cards = Array.from({ length: perPage }, (_, i) => ({ type: 'episode', data: this.fromPending(res, i) }))
    cards.more = res.then((items) => items.length === perPage, () => false) // sections.js `hasMore`
    cards.answer = res.then(() => 'real', () => 'failed') // sections.js `answerOf`
    return cards
  }

  async fromPending (result, i) {
    const array = await result
    return array[i]
  }

  async getContentChanged (page, perPage, url, ignoreChanged = false, homeRow = false) {
    let content
    try {
      content = await getRSSContent(url)
    } catch (e) {
      const cachedEntry = await cache.cachedEntry(caches.QUERY_RSS, feedKey(url), true)
      if (cachedEntry) {
        debug(`Failed to request RSS feed for ${url}, this is likely due to an outage... falling back to cached data.`)
        content = DOMPARSER(cachedEntry, 'text/xml')
      }
      if (!isFeed(content)) throw e // also a web page an earlier version saved as the feed
    }
    if (!content) return false

    const pullDate = +(new Date(content.querySelector('pubDate')?.textContent))
    // A feed without a date (a search nothing matched yet) is told apart by what it lists.
    const pubDate = isValidNumber(pullDate) ? pullDate * page * perPage : `${page}:${perPage}:${[...content.querySelectorAll('item')].map((item) => item.textContent).join('\n')}`
    const chineseMode = homeRow ? settings.value.chineseAnime : 'all'
    const adultMode = settings.value.adult
    if (!ignoreChanged && this.resultMap[url]?.date === pubDate && this.resultMap[url]?.chineseAnime === chineseMode && this.resultMap[url]?.adult === adultMode && this.resultMap[url]?.homeRow === homeRow) return false

    cache.cacheEntry(caches.QUERY_RSS, feedKey(url), { mappings: true }, new XMLSerializer().serializeToString(content), Date.now() + getRandomInt(10, 15) * 60 * 1000)
    return { content, pubDate, pullDate }
  }

  async _getMediaForRSS (page, perPage, url, ignoreChanged = false, prefetched = null, homeRow = false) {
    debug(`Getting media for RSS feed ${url} page ${page} perPage ${perPage}`)
    const changed = prefetched || await this.getContentChanged(page, perPage, url, ignoreChanged, homeRow)
    if (!changed) return this.resultMap[url]?.result || []
    debug(`Feed ${url} has changed, updating`)

    const index = (page - 1) * perPage
    const targetPage = [...changed.content.querySelectorAll('item')].slice(index, index + perPage)
    const items = parseRSSNodes(targetPage)
    const rawResult = this.structureResolveResults(items)

    const encodedUrl = feedKey(url)
    await this.findNewReleasesAndNotify(rawResult, cache.getEntry(caches.NOTIFICATIONS, 'lastRSS')?.[encodedUrl]?.date)
    if (isValidNumber(changed.pullDate)) cache.setEntry(caches.NOTIFICATIONS, 'lastRSS', (current) => ({...current, [encodedUrl]: { date: changed.pullDate }}))

    const chineseMode = homeRow ? settings.value.chineseAnime : 'all'
    const adultMode = settings.value.adult
    const hideItem = (item) => item?.media && (isHiddenByAdult(item.media, adultMode) || (homeRow && chineseMode !== 'all' && shouldHideChineseAnime(item.media, chineseMode)))
    const result = adultMode !== 'hentai' || (homeRow && chineseMode !== 'all')
      ? rawResult.then((arr) => arr.map((p) => p.then((item) => hideItem(item) ? null : item)))
      : rawResult

    const kept = this.resultMap[url] = {
      date: changed.pubDate,
      homeRow,
      chineseAnime: chineseMode,
      adult: adultMode,
      result
    }
    // A failed one is not kept: the same feed asked for again counted as unchanged and got the same failure back.
    result.catch(() => { if (this.resultMap[url] === kept) delete this.resultMap[url] })
    return result
  }

  async findNewReleasesAndNotify (results, oldDate) {
    if (!oldDate) return
    const res = await Promise.all(await results)
    const newReleases = res.filter((item) => item && item.date?.getTime() > oldDate)
    debug(`Found ${newReleases?.length} new releases, notifying...`)
    for (const { media, parseObject, episode, link, hash, date } of newReleases) {
      if (isHiddenByAdult(media, settings.value.adult)) continue
      const notify = (!media?.mediaListEntry && settings.value.rssNotify?.includes('NOTONLIST')) || (media?.mediaListEntry && settings.value.rssNotify?.includes(media?.mediaListEntry?.status))
      const dubbed = await malDubs.isDubMedia(parseObject)
      if (notify && (!settings.value.preferDubs || (media?.status === 'FINISHED' && !['CURRENT', 'REPEATING']?.includes(media?.mediaListEntry?.status)) || dubbed || !(await malDubs.isDubMedia(media)) || await isSubbedProgress(media))) {
        const highestEp = isValidNumber(episode) ? Number(episode) : Number(episodesList.handleArray(episode, episode)?.last)
        const progress = media?.mediaListEntry?.progress
        const behind = progress < (highestEp - 1)
        queueNotification({
          id: media?.id,
          title: anilistClient.title(media) || parseObject.anime_title,
          message: `${media?.format === 'MOVIE' && (media?.episodes ?? 0) <= 1 ? `The Movie` : isValidNumber(highestEp) ? `${media?.episodes === highestEp ? `The wait is over! ` : ``}Episode ${highestEp}` : parseObject?.anime_title?.match(/S(\d{2})/) ? `Season ${parseInt(parseObject.anime_title.match(/S(\d{2})/)[1], 10)}` : `Batch`} (${dubbed ? 'Dub' : 'Sub'}) ${isValidNumber(highestEp) || media?.format === 'MOVIE' ? `is out${media?.format !== 'MOVIE' && media?.episodes === highestEp ? `, this season is now ready to binge` : ``}!` : `is now ready to binge!`}`,
          icon: media?.coverImage.medium,
          iconXL: media?.coverImage?.extraLarge,
          heroImg: media?.bannerImage || (media?.trailer?.id && `https://i.ytimg.com/vi/${media?.trailer?.id}/hqdefault.jpg`),
          episode: isValidNumber(highestEp) ? highestEp : (parseObject?.anime_title?.match(/S(\d{2})/) ? parseInt(parseObject.anime_title.match(/S(\d{2})/)[1], 10) : highestEp),
          timestamp: Math.floor(new Date(date).getTime() / 1000),
          format: media?.format,
          season: !isValidNumber(highestEp) && parseObject.anime_title.match(/S(\d{2})/),
          dub: dubbed,
          click_action: 'TORRENT',
          hash: hash,
          magnet: link,
          button: [
            { text: `${!progress || progress === 0 ? 'Start Watching' : behind ? 'Continue Watching' : 'Watch Now'}`, activation: `${!progress || progress === 0 || behind ? 'shiro://search/' + media?.id : 'shiro://torrent/' + link}` },
            { text: 'View Anime', activation: `shiro://anime/${media?.id}` }
          ],
          activation: {
            type: 'protocol',
            launch: `shiro://anime/${media?.id}`
          }
        })
      }
    }
  }

  async structureResolveResults (items) {
    let resolveIndex = 0
    let resolvedData = []
    const processedItems = items.map(item => {
      if (item.hash) {
        const idData = getId(item.hash, {})
        if (idData && idData.files?.length) {
          return {
            fromId: true,
            original: item,
            ...idData,
            media: cache.getMedia(idData.mediaId),
            ...(!idData.parseObject && idData.files?.length ? { parseObject: idData.files[0].parseObject } : {}),
            ...(!idData.episodeRange && idData.files?.length === 1 ? { episodeRange: idData.files[0].episodeRange || idData.files[0].parseObject?.episodeRange } : {}),
            ...(!idData.episode && idData.files?.length === 1 ? { episode: idData.files[0].episode || idData.files[0].parseObject?.episode_number } : {}),
            ...(!idData.season && idData.files?.length === 1 ? { season: idData.files[0].season || idData.files[0].parseObject?.anime_season } : {}),
            ...(!idData.failed && idData.files?.length === 1 ? { failed: idData.files[0].failed || idData.files[0].parseObject?.failed } : {})
          }
        }
      }
      return { fromId: false, original: item }
    })

    const unresolvedItems = processedItems.filter(item => !item.fromId).map(item => item.original.title)
    if (unresolvedItems.length > 0) resolvedData = await AnimeResolver.resolveFileAnime(unresolvedItems)
    const results = processedItems.map(item => {
      if (item.fromId) {
        const { original, fromId, ...rest } = item
        return { ...item.original, ...rest }
      } else {
        const resolved = resolvedData[resolveIndex]
        resolveIndex++
        return { ...item.original, ...resolved }
      }
    })

    return results.map(async (result, i) => {
      const res = {
        ...result,
        episodeData: undefined,
        date: undefined,
        link: undefined,
        hash: undefined,
        onclick: undefined
      }
      res.date = items[i].date
      res.link = items[i].link
      res.hash = items[i].hash
      if (!res.episodeRange && !res.parseObject?.episodeRange) {
        const rangeEpisodes = episodesList.handleArray(res.episode, res.parseObject?.file_name)
        if (rangeEpisodes) res.episodeRange = rangeEpisodes
      }
      if (res.media?.id) {
        const requestEpisode = res.episodeRange?.first || res.parseObject?.episodeRange?.first || res.episode
        try {
          res.episodeData = (await getEpisodeMetadataForMedia(res.media))?.[requestEpisode]
        } catch (e) {
          debug(`Warn: failed fetching episode metadata for ${res.media.title?.userPreferred} episode ${requestEpisode}:`, e.stack)
        }
      }
      res.onclick = () => add(res.link, { media: res.media, episode: res.episode, episodeRange: res.episodeRange }, res.hash || res.link)
      return res
    })
  }
}

export const RSSManager = new RSSMediaManager()