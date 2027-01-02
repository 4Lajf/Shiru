<script>
  /**
   * "Air dates": a show's episodes with the day each aired or airs, and the weeks that had none (owner 2026-11-11: "see the airing
   * dates of episodes so you can observe the week the episiode was delayed where there was no episodes"). Opened from the show's
   * menu (ShowContextMenu.svelte). Rows and words: modules/seasonal/airDates.js; the day and the clock: modules/humanDate.js, in the
   * viewer's own time and patterns.
   *
   * The look: the header (cover, title, the show's usual day and time) stays put while the list scrolls under it. Aired episodes are
   * quieter, the next one sits on a lighter fill with its countdown inline, and a week without an episode is a dashed row of its own.
   * Plain highlights only (R6): fills, never a coloured bar or glow.
   */
  import { onDestroy, tick } from 'svelte'
  import { readable } from 'svelte/store'
  import { X, ExternalLink } from 'lucide-svelte'
  import SoftModal from '@/components/modals/SoftModal.svelte'
  import ErrorDetails from '@/components/ErrorDetails.svelte'
  import { registerBackOverlay } from '@/modules/navigation.js'
  import { anilistClient } from '@/modules/providers/anilist/anilist.js'
  import { COMMON } from '@/modules/bridge.js'
  import { SUPPORTS } from '@/modules/support.js'
  import { noHover } from '@/modules/lib/noHover.js'
  import { airDatesMedia, closeAirDates, ownAirTimes, airTimesPage, aniZipAirTimesFor } from '@/modules/seasonal/airDatesPanel.js'
  import { airDateRows, airDateWords, airDatesFailedLine, rowToOpenOn } from '@/modules/seasonal/airDates.js'
  import { scheduleDelaysByMedia } from '@/modules/seasonal/delayNotice.js'
  import { humanMonthDay, humanTime, humanWeekday } from '@/modules/humanDate.js'
  import { cutText } from '@/modules/lib/cutText.js'

  /** The time now, moved on twice a minute: the next episode's countdown counts down. */
  const minute = readable(Date.now(), (set) => {
    const timer = setInterval(() => set(Date.now()), 30_000)
    return () => clearInterval(timer)
  })

  let times = []
  let page = 0
  let more = false
  let loading = false
  /** Counts the shows opened: an answer for one that is no longer open is dropped, and does not hold up the next one's. */
  let turn = 0
  let failed = null
  let shownFor = null
  let listEl = null
  let coverFailed = false

  $: media = $airDatesMedia
  let displayMedia = null
  $: if (media) displayMedia = media
  let unregBack = null
  $: if (media) {
    if (!unregBack) unregBack = registerBackOverlay(() => { closeAirDates({ back: true }); return true })
  } else if (unregBack) {
    unregBack()
    unregBack = null
  }
  onDestroy(() => { unregBack?.(); unregBack = null })
  // Closed, no show is kept as shown: opened again, the same show is asked for again (a failed load, or days later a newer list).
  $: if (!media) shownFor = null
  $: if (media && (media?.id ?? null) !== shownFor) start(media)
  $: rows = airDateRows(times, {
    now: $minute,
    delays: displayMedia?.id ? $scheduleDelaysByMedia?.[displayMedia.id] : null
  })
  $: openOn = rowToOpenOn(rows)
  $: cover = coverFailed ? '' : (displayMedia?.coverImage?.medium || displayMedia?.coverImage?.large || displayMedia?.coverImage?.extraLarge || '')
  $: episodes = rows.filter((r) => r.kind === 'episode')
  $: summary = summaryLine(episodes)
  // The newest dates come first; each later load brings earlier ones.
  $: failedLine = airDatesFailedLine({ page, shown: rows.length })

  /** A day short with its weekday ("Thu, 26 Nov"), the year added only when it is not this one. @param {number} at */
  function dayShort (at) {
    const d = new Date(at)
    return `${humanWeekday(d)}, ${humanMonthDay(d, { year: d.getFullYear() !== new Date($minute).getFullYear() })}`
  }

  /**
   * "Thursdays at 13:30 · 12 episodes": the day and time most of the show's episodes air on, in the viewer's own time; only the
   * count when no day and time is shared by most of them (or dates come from ani.zip without exact clock times).
   * @param {Array<{ at: number, dateOnly?: boolean }>} list
   */
  function summaryLine (list) {
    if (!list.length) return 'Air dates'
    const count = `${list.length} ${list.length === 1 ? 'episode' : 'episodes'}`
    if (list.every((e) => e.dateOnly)) return count
    const tally = new Map()
    for (const e of list) {
      const d = new Date(e.at)
      const key = `${d.getDay()} ${humanTime(d)}`
      tally.set(key, { n: (tally.get(key)?.n || 0) + 1, at: e.at })
    }
    const [best] = [...tally.values()].sort((a, b) => b.n - a.n)
    if (list.length < 2 || best.n * 2 < list.length) return count
    const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(new Date(best.at))
    return `${weekday}s at ${humanTime(best.at)} · ${count}`
  }

  async function start (show) {
    shownFor = show?.id ?? null
    turn++
    loading = false
    times = show ? ownAirTimes(show) : []
    page = 0
    more = false
    failed = null
    coverFailed = false
    if (!show) return
    await load(show.id, true, show)
  }

  /** The next page of air times (the newest first); falls back to ani.zip when AniList holds no schedule for the show. */
  async function load (id, first = false, show = media) {
    if (loading) return
    loading = true
    const mine = turn
    const got = await airTimesPage(id, page + 1)
    if (mine !== turn) return
    if (got.failed) {
      failed = got.error || 'no answer'
    } else {
      failed = null
      page += 1
      more = got.more
      const next = page === 1 ? [...got.times, ...(show?.nextAiringEpisode?.airingAt ? [show.nextAiringEpisode] : [])] : [...times, ...got.times]
      if (page === 1 && !next.length && show) {
        const fallback = await aniZipAirTimesFor(show)
        if (mine !== turn) return
        times = fallback
      } else {
        times = next
      }
    }
    loading = false
    if (first) {
      await tick()
      const target = listEl?.querySelector('.open-on')
      if (listEl && target) {
        const listRect = listEl.getBoundingClientRect()
        const rowRect = target.getBoundingClientRect()
        listEl.scrollTop += (rowRect.top - listRect.top) - (listEl.clientHeight - rowRect.height) / 2
      }
    }
  }

  function onKey (/** @type {KeyboardEvent} */ e) {
    if (media && e.key === 'Escape') {
      e.stopPropagation()
      closeAirDates()
    }
  }

  const rowKey = (row) => (row.kind === 'episode' ? `e${row.episode}` : `${row.kind}${row.kind === 'none' ? row.at : row.from}`)
</script>

<svelte:window on:keydown|capture={onKey} />

<SoftModal class='air-dates-sheet m-0 w-full wm-600 mh-full mx-20' overflowY='auto' sheetOnPhone={true} showModal={!!media} close={closeAirDates} id='air_dates'>
  {#if displayMedia}
    <div class='air-shell d-flex flex-column'>
      <div class='air-head d-flex align-items-center flex-shrink-0'>
        <div class='air-cover flex-shrink-0 overflow-hidden bg-dark-light'>
          {#if cover}
            <img src={cover} alt='' class='w-full h-full' on:error={() => { coverFailed = true }} />
          {/if}
        </div>
        <div class='mw-0 flex-1 ml-15'>
          <div class='font-size-18 font-weight-semi-bold text-white text-truncate' use:cutText>{anilistClient.title(displayMedia) || 'Air dates'}</div>
          <div class='text-muted font-size-14 text-truncate air-summary' use:cutText>
            Air dates{#if summary !== 'Air dates'}<span class='air-dot'>·</span>{summary}{/if}
          </div>
        </div>
        <button type='button' class='ui-btn ui-btn-ghost ui-btn-icon air-close flex-shrink-0 ml-10' aria-label='Close' title='Close' on:click={closeAirDates}>
          <X size='1.7rem' strokeWidth='2.3' />
        </button>
      </div>

      <div class='air-list flex-1' bind:this={listEl}>
        {#if more && displayMedia}
          <button type='button' class='ui-btn ui-btn-quiet ui-btn-sm air-earlier w-full mb-5' disabled={loading} on:click={() => load(displayMedia.id)}>
            {loading ? 'Loading earlier episodes…' : 'Earlier episodes'}
          </button>
        {/if}
        <div class='air-rows'>
        {#each rows as row, i (rowKey(row))}
          {@const words = airDateWords(row, { now: $minute })}
          {#if row.kind === 'episode'}
            {@const aired = row.at <= $minute}
            <!-- Without a mouse (TV, touch) each row's date is a stop for the arrows, so a remote walks down a long timeline, the list scrolls with it and a cut date shows in full (review of 4 Dec). -->
            <div class='air-row' class:aired class:is-next={row.next} class:has-note={!!(row.reason || row.url)} class:open-on={i === openOn}>
              <div class='air-main d-flex align-items-center'>
                <span class='air-node flex-shrink-0' aria-hidden='true'></span>
                <span class='air-what flex-shrink-0'>{words.what}</span>
                <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
                <span class='air-day flex-1 mw-0 text-truncate' tabindex={$noHover ? 0 : undefined} title={words.countdown ? `${words.when} · ${words.countdown}` : words.when} data-tip-overflow use:cutText>
                  {dayShort(row.at)}{#if words.countdown}<span class='air-sep' aria-hidden='true'>·</span><span class='air-countdown'>{words.countdown}</span>{/if}
                </span>
                {#if !row.dateOnly}
                  <span class='air-time flex-shrink-0'>{humanTime(row.at)}</span>
                {/if}
              </div>
              {#if row.reason || (row.url && !SUPPORTS.isTV)}
                <div class='air-note d-flex align-items-center justify-content-between'>
                  {#if row.reason}
                    <span class='mw-0 text-truncate' title={row.reason} data-tip-overflow use:cutText>{row.reason}</span>
                  {:else}
                    <span></span>
                  {/if}
                  {#if row.url && !SUPPORTS.isTV}
                    <button type='button' class='ui-btn ui-btn-ghost ui-btn-sm air-break-link tv-focus-pill flex-shrink-0 pointer' on:click={() => COMMON.openURI(row.url)}>
                      <span>{row.urlLabel || 'Announcement'}</span>
                      <ExternalLink size='1.15rem' class='flex-shrink-0' />
                    </button>
                  {/if}
                </div>
              {/if}
            </div>
          {:else}
            <div class='air-row air-break' class:open-on={i === openOn}>
              <div class='air-main d-flex align-items-center'>
                <span class='air-node flex-shrink-0' aria-hidden='true'></span>
                <span class='air-what flex-shrink-0'>{words.what}</span>
                <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
                <span class='air-day flex-1 mw-0 text-truncate' tabindex={$noHover ? 0 : undefined} title={row.reason ? `${words.when} · ${row.reason}` : words.when} data-tip-overflow use:cutText>
                  {row.kind === 'none' ? dayShort(row.at) : words.when}{#if row.reason}<span class='air-break-sep' aria-hidden='true'>·</span><span class='air-break-reason'>{row.reason}</span>{/if}
                </span>
                {#if row.url && !SUPPORTS.isTV}
                  <button type='button' class='ui-btn ui-btn-ghost ui-btn-sm air-break-link tv-focus-pill flex-shrink-0 pointer' on:click={() => COMMON.openURI(row.url)}>
                    <span>{row.urlLabel || 'Announcement'}</span>
                    <ExternalLink size='1.15rem' class='flex-shrink-0' />
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        {:else}
          {#if loading}
            {#each [0, 1, 2, 3, 4, 5] as idx (idx)}
              <div class='air-row' aria-hidden='true'>
                <div class='air-main d-flex align-items-center'>
                  <span class='air-node flex-shrink-0'></span>
                  <span class='air-what flex-shrink-0'><span class='skeloader rounded sk-air-what' /></span>
                  <span class='air-day flex-1 mw-0'><span class='skeloader rounded sk-air-day' /></span>
                  <span class='air-time flex-shrink-0 d-flex justify-content-end'><span class='skeloader rounded sk-air-time' /></span>
                </div>
              </div>
            {/each}
          {:else}
            <div class='air-empty text-muted'>{failed ? failedLine : 'No air dates are known for this show.'}</div>
          {/if}
        {/each}
        </div>
        {#if failed}
          {#if rows.length}
            <div class='text-muted font-size-14 mt-10'>{failedLine}</div>
          {/if}
          <ErrorDetails raw={failed} line={failedLine} />
        {/if}
      </div>
    </div>
  {/if}
</SoftModal>

<style>
  :global(.air-dates-sheet) {
    background: var(--surface-card) !important;
    border: 1px solid var(--hairline-control);
    border-radius: var(--radius-modal, 0.75rem) !important;
    box-shadow: var(--tip-shadow);
  }
  .air-shell {
    max-height: min(78vh, 68rem);
    min-height: 0;
  }
  .air-head {
    padding: 1.8rem 1.8rem 1.4rem 1.8rem;
    border-bottom: 1px solid hsla(var(--white-color-hsl), 0.06);
  }
  .air-summary {
    font-variant-numeric: tabular-nums;
  }
  .air-cover {
    width: 4.4rem;
    height: 6.2rem;
    border-radius: var(--media-radius, 0px);
  }
  .air-cover img {
    object-fit: cover;
    display: block;
  }
  .air-dot {
    padding: 0 0.6rem;
  }
  .air-close {
    --ui-btn-height: 3.6rem;
  }
  /* A finger: Close is as large as the app's other touch buttons (31 pixels on a phone; look of 3 Dec). */
  @media (pointer: coarse) {
    .air-close {
      --ui-btn-height: 4.2rem;
    }
  }

  .air-list {
    overflow-y: auto;
    min-height: 0;
    padding: 0.8rem 1rem 1.4rem 1rem;
    overscroll-behavior: contain;
  }
  .air-earlier {
    --ui-btn-radius: var(--base-border-radius, 0.4rem);
  }

  .air-row {
    position: relative;
    padding: 0.75rem 1rem 0.75rem 2.6rem;
    border-radius: var(--base-border-radius, 0.4rem);
    font-size: 1.45rem;
    line-height: 1.3;
    font-variant-numeric: tabular-nums;
    border: 1px solid transparent;
  }
  /* The timeline: a thin neutral line through every row, a dot per episode. */
  .air-row::before {
    content: '';
    position: absolute;
    left: 1.15rem;
    top: 0;
    bottom: 0;
    width: 1px;
    background: hsla(var(--white-color-hsl), 0.08);
  }
  .air-rows > .air-row:first-child::before { top: 50%; }
  .air-rows > .air-row:last-child::before { bottom: 50%; }
  .air-rows > .air-row.has-note:first-child::before { top: 1.69rem; }
  .air-rows > .air-row.has-note:last-child::before { bottom: calc(100% - 1.69rem); }
  .air-main {
    position: relative;
  }
  .air-node {
    position: absolute;
    left: calc(1.15rem - 0.35rem + 0.5px);
    top: 50%;
    width: 0.7rem;
    height: 0.7rem;
    margin-top: -0.35rem;
    border-radius: 50%;
    background: hsla(var(--white-color-hsl), 0.55);
  }
  .air-main .air-node {
    left: calc(-1.45rem - 0.35rem + 0.5px);
  }
  .air-what {
    width: 11rem;
    font-weight: 600;
  }
  .air-day {
    color: hsla(var(--white-color-hsl), 0.85);
  }
  .air-time {
    width: 7rem;
    text-align: right;
    color: var(--ink-muted);
  }

  .aired {
    color: var(--ink-muted);
  }
  .aired .air-what { font-weight: 500; }
  .aired .air-day { color: var(--ink-muted); }
  .aired .air-time { color: var(--ink-muted); }
  .aired .air-node { background: hsla(var(--white-color-hsl), 0.22); }

  .is-next {
    background: hsla(var(--white-color-hsl), 0.075);
    margin: 0.3rem 0;
  }
  .is-next .air-what { color: var(--ink-strong); }
  .is-next .air-day { color: var(--ink-strong); }
  .is-next .air-time { color: var(--ink-body); }
  .is-next .air-main .air-node {
    background: var(--ink-strong);
    width: 0.9rem;
    height: 0.9rem;
    margin-top: -0.45rem;
    left: calc(-1.45rem - 0.45rem + 0.5px);
  }
  .air-sep {
    padding: 0 0.6rem;
    color: hsla(var(--white-color-hsl), 0.3);
  }
  .air-countdown {
    color: var(--ink-muted);
    font-weight: 400;
  }

  .air-note {
    gap: 1rem;
    margin-top: 0.25rem;
    padding-left: 11rem;
    font-size: 1.2rem;
    line-height: 1.3;
    color: var(--ink-muted);
  }
  .aired .air-note { color: var(--ink-muted); }
  .is-next .air-note {
    margin-top: 0.4rem;
    color: var(--ink-muted);
  }

  /* A week without an episode: its own muted row, set in from the episodes, so the gap is seen at a glance. */
  .air-break {
    margin: 0.3rem 0 0.3rem 1.6rem;
    padding-left: 1rem;
    border: 0;
    background: var(--surface-subtle);
    color: var(--ink-muted);
    font-size: 1.35rem;
  }
  .air-break::before { left: -0.45rem; }
  .air-break .air-main .air-node {
    left: calc(-1.45rem - 0.35rem + 0.5px);
    background: transparent;
    border: 1px solid hsla(var(--white-color-hsl), 0.35);
  }
  .air-break .air-what {
    font-weight: 500;
    font-style: italic;
  }
  .air-break .air-day { color: var(--ink-muted); }
  .air-break-sep {
    padding: 0 0.6rem;
    color: hsla(var(--white-color-hsl), 0.28);
  }
  .air-break-reason {
    color: var(--ink-muted);
  }
  .air-break-link {
    --ui-btn-height: 2.4rem;
    --ui-btn-px: 0.6rem;
    --ui-btn-gap: 0.45rem;
    --ui-btn-font-size: 1.2rem;
    --ui-btn-font-weight: 500;
    margin: -0.2rem -0.6rem -0.2rem 1rem;
  }
  @media (max-width: 480px) {
    .air-break .air-main {
      flex-wrap: wrap;
      row-gap: 0.35rem;
    }
    .air-break-link {
      margin-left: auto;
    }
    .air-note {
      padding-left: 0;
      flex-wrap: wrap;
      row-gap: 0.25rem;
    }
    /* Narrower episode and time columns, so the next episode's day and countdown fit beside them ("in 2d 0…" was cut);
       a longer label or time widens its column instead of running into the day (look of 3 Dec). */
    .air-what {
      width: auto;
      min-width: 8.5rem;
      padding-right: 0.5rem;
    }
    .air-time {
      width: auto;
      min-width: 5.8rem;
      padding-left: 0.5rem;
    }
  }

  /* A phone: the next episode's countdown goes on its own line under the date, where it was cut ("in 1d 23h 5…";
     review of 4 Dec). */
  @media (pointer: coarse) and (max-width: 575px) {
    .air-sep {
      display: none;
    }
    .air-countdown {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }

  .air-empty {
    padding: 2rem 1rem;
    text-align: center;
  }
  /* Native Android TV Tier 5 row focus (button focus uses shared .tv-focus-pill in common/styles/platforms.css). */
  :global(:root.tv) .air-row:focus-within,
  :global(:root.gamepad-nav) .air-row:focus-within {
    background: var(--tv-fill-row) !important;
    box-shadow: none !important;
  }
  :global(:root.tv) .air-day:focus,
  :global(:root.gamepad-nav) .air-day:focus { box-shadow: none !important; outline: none !important; }
  .sk-air-what,
  .sk-air-day,
  .sk-air-time {
    display: inline-block;
    height: 1.3rem;
    background: var(--dark-color-very-light);
    vertical-align: middle;
  }
  .sk-air-what { width: 7.4rem; }
  .sk-air-day { width: min(14rem, 72%); }
  .sk-air-time { width: 4.4rem; }
  :global(:root.phone:not(.tv)) :global(.air-dates-sheet) {
    width: 100% !important;
    max-width: 560px !important;
    margin: 0 !important;
    border-radius: 14px 14px 0 0 !important;
    border-bottom: 0 !important;
    padding-bottom: max(12px, var(--safe-area-bottom, 0px), var(--safe-area-navigation-bottom, 0px)) !important;
  }
  :global(:root.phone:not(.tv)) .air-close {
    --ui-btn-height: 36px;
  }
  :global(:root.phone:not(.tv)) .air-earlier,
  :global(:root.phone:not(.tv)) .air-break-link {
    --ui-btn-height: 36px;
  }
  @media (max-height: 500px) {
    :global(:root.phone:not(.tv)) .air-shell {
      max-height: 90vh;
      max-height: 90dvh;
    }
  }
</style>
