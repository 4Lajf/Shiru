/**
 * A show's right-click / long-press menu order: Play, grouped "Download…" submenu (Download episode,
 * Download missing episodes, Download entire anime, Find downloads), then "Open details", "Edit list…",
 * and "Remove from Continue Watching" (Pause / Drop / Remove from list). Disabled "Watch online" placeholder
 * stays removed (R539). Poster clicks (R427/R539): one click opens download search, double click plays the
 * first-choice download, middle click opens show details.
 *
 * Run: node --experimental-default-type=module scripts/show-menu-order-selftest.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const menu = read('common/components/ShowContextMenu.svelte')
assert.ok(!menu.includes("<span class='menu-item-text'>Watch online</span>"), 'disabled Watch online placeholder removed (R539)')

// Main view order: Play -> Download… submenu -> Open details -> Edit list… -> Remove from Continue Watching
const mainOrder = [
  'on:click={streamBest} disabled={grabbing || rows.play.off}',
  'on:click={onDownloadTriggerClick}',
  "<span class='menu-item-text'>Open details</span>",
  'on:click={openEditList}',
  'on:click={onRemoveTriggerClick}'
]
const mainAt = mainOrder.map((row) => menu.indexOf(row))
assert.ok(mainAt.every((i) => i > 0), `every main menu row is present (${mainAt})`)
assert.deepEqual([...mainAt].sort((a, b) => a - b), mainAt, 'main menu rows are in order')

// Download submenu order: Download episode -> Download missing -> Download entire anime -> Find downloads
const downloadOrder = [
  'on:click={downloadBest} disabled={grabbing || rows.download.off}',
  'on:click={downloadMissing} disabled={grabbing || rows.missing.off}',
  'on:click={downloadEntireAnime} disabled={grabbing || isOffline || !airedCount}',
  'on:click={() => search()} disabled={grabbing || rows.find.off}'
]
const dlAt = downloadOrder.map((row) => menu.indexOf(row))
assert.ok(dlAt.every((i) => i > 0), `every download submenu row is present (${dlAt})`)
assert.deepEqual([...dlAt].sort((a, b) => a - b), dlAt, 'download submenu rows are in order')

// Remove from Continue Watching choices: Pause -> Drop -> Remove from list
const removeOrder = [
  "on:click={() => moveContinueStatus('PAUSED')}",
  "on:click={() => moveContinueStatus('DROPPED')}",
  'on:click={removeEntryFromList}'
]
const rmAt = removeOrder.map((row) => menu.indexOf(row))
assert.ok(rmAt.every((i) => i > 0), `every continue-watching removal choice is present (${rmAt})`)
assert.deepEqual([...rmAt].sort((a, b) => a - b), rmAt, 'continue-watching removal choices are in order')

const card = read('common/modals/torrent/components/TorrentCard.svelte')
assert.ok(!card.includes("<span class='menu-item-text'>Watch online</span>"), 'disabled Watch online placeholder removed from TorrentCard (R539)')

const poster = read('common/routes/seasonal/components/MissedPosterCard.svelte')
assert.ok(poster.includes("const POSTER_GESTURES = { search: 'Click', play: 'Double-click', details: 'Middle-click' }"), 'the menu names each click')
const body = (name) => poster.slice(poster.indexOf(`function ${name} (`), poster.indexOf('\n  }\n', poster.indexOf(`function ${name} (`)))
assert.match(body('handlePosterClick'), /openTorrentSearch\(\)/, 'one click: the download search')
assert.match(body('handlePosterDblClick'), /streamBest\(\)/, 'double click: plays the first-choice download')
assert.match(body('handlePosterAuxClick'), /openAnimeDetails\(media\)/, 'middle click: opens show details')
console.log('show-menu-order selftest: ok')
