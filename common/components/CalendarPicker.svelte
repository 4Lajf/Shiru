<script context='module'>
  let count = 0
</script>

<script>
  import { createEventDispatcher, tick } from 'svelte'
  import { Calendar, ChevronLeft, ChevronRight, ChevronDown, X } from 'lucide-svelte'
  import { popover } from '@/modules/lib/popover.js'
  import { hasNoHover } from '@/modules/lib/noHover.js'
  import { popoverPop } from '@/modules/motion.js'

  /** A date field: the date written out ("Oct 4, 2026"), and a calendar of the app's own that opens from it. The date is kept as
   * `YYYY-MM-DD`, or '' when there is none. The field takes its fill, edge, corner and height from the window it sits in, as the
   * number fields do. */
  export let value = ''
  export let id = undefined
  /** What the date is, for the names read out ("Start date"). */
  export let label = 'Date'
  export let placeholder = 'Not set'
  /** The date is not a valid one where it stands (a finish before the start): the field is drawn red. */
  export let wrong = false

  const dispatch = createEventDispatcher()
  const uid = `cal-${++count}`
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  const WEEKDAYS = [['Mo', 'Monday'], ['Tu', 'Tuesday'], ['We', 'Wednesday'], ['Th', 'Thursday'], ['Fr', 'Friday'], ['Sa', 'Saturday'], ['Su', 'Sunday']]
  /** A page of years, and the years the calendar turns between: whole pages. */
  const YEARS_SHOWN = 12
  const FIRST_YEAR = 1900
  const LAST_YEAR = FIRST_YEAR + YEARS_SHOWN * 17 - 1

  /** @param {number} number */
  const pad = (number, length = 2) => String(number).padStart(length, '0')
  /** A day of the viewer's own calendar, at noon so no clock change moves it to its neighbour. */
  function dateOf (year, month, day) {
    const date = new Date(2000, 0, 1, 12)
    date.setFullYear(year, month, day)
    return date
  }
  /** @param {Date} date */
  const write = (date) => `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  /** @param {string} string @returns {Date | null} null for anything that is not a real day */
  function read (string) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(string || '')
    if (!parts) return null
    const date = dateOf(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))
    return write(date) === string ? date : null
  }
  /** @param {Date} date @param {number} days */
  const shiftDays = (date, days) => dateOf(date.getFullYear(), date.getMonth(), date.getDate() + days)
  /** The same day so many months on; the month's last day when it has no such day. @param {Date} date @param {number} months */
  function shiftMonths (date, months) {
    const first = dateOf(date.getFullYear(), date.getMonth() + months, 1)
    return dateOf(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), daysIn(first.getFullYear(), first.getMonth())))
  }
  const daysIn = (year, month) => dateOf(year, month + 1, 0).getDate()
  const clampYear = (year) => Math.max(FIRST_YEAR, Math.min(LAST_YEAR, year))
  const pageOf = (year) => FIRST_YEAR + Math.floor((clampYear(year) - FIRST_YEAR) / YEARS_SHOWN) * YEARS_SHOWN

  let open = false
  /** @type {'days' | 'months' | 'years'} */
  let view = 'days'
  /** The month on show. */
  let year = 2000
  let month = 0
  /** The first year of the page of years on show. */
  let page = FIRST_YEAR
  /** The day the keyboard is on, always one of the month on show. */
  let active = ''
  /** The month (0 to 11) or the year the keyboard is on, while months or years are on show. */
  let pick = 0
  /** Today, read when the calendar opens. */
  let now = ''
  /** @type {HTMLElement} */
  let field
  /** @type {HTMLButtonElement} */
  let main
  /** @type {HTMLElement} */
  let panel

  $: chosen = read(value)
  $: shown = chosen ? `${MONTHS[chosen.getMonth()].slice(0, 3)} ${chosen.getDate()}, ${chosen.getFullYear()}` : ''
  $: weeks = open && view === 'days' ? weeksOf(year, month) : []
  $: picks = !open || view === 'days' ? [] : picksOf(view, year, month, page, now)
  $: atStart = view === 'days' ? year === FIRST_YEAR && month === 0 : view === 'months' ? year === FIRST_YEAR : page === FIRST_YEAR
  $: atEnd = view === 'days' ? year === LAST_YEAR && month === 11 : view === 'months' ? year === LAST_YEAR : page + YEARS_SHOWN > LAST_YEAR
  $: backName = view === 'days' ? 'Previous month' : view === 'months' ? 'Previous year' : 'Earlier years'
  $: onName = view === 'days' ? 'Next month' : view === 'months' ? 'Next year' : 'Later years'

  /** Six weeks from the Monday on or before the month's first day: the month, with the days of its neighbours around it. */
  function weeksOf (year, month) {
    const before = (dateOf(year, month, 1).getDay() + 6) % 7
    return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
      const date = dateOf(year, month, 1 - before + week * 7 + weekday)
      return {
        key: write(date),
        day: date.getDate(),
        outside: date.getMonth() !== month,
        name: `${WEEKDAYS[weekday][1]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`
      }
    }))
  }

  /** The twelve months of the year on show, or a page of twelve years, in rows of three. */
  function picksOf (view, year, month, page, now) {
    const today = read(now)
    const all = view === 'months'
      ? MONTHS.map((name, index) => ({ key: index, text: name.slice(0, 3), name: `${name} ${year}`, chosen: index === month, now: !!today && today.getFullYear() === year && today.getMonth() === index }))
      : Array.from({ length: YEARS_SHOWN }, (_, index) => page + index).map((each) => ({ key: each, text: String(each), name: String(each), chosen: each === year, now: !!today && today.getFullYear() === each }))
    return [0, 3, 6, 9].map((from) => all.slice(from, from + 3))
  }

  /** The keyboard goes to a day, and the month on show follows it. @param {Date} date */
  function go (date) {
    if (date.getFullYear() < FIRST_YEAR || date.getFullYear() > LAST_YEAR) return
    active = write(date)
    year = date.getFullYear()
    month = date.getMonth()
  }

  function focusGrid () {
    const grid = /** @type {HTMLElement | null} */ (panel?.querySelector('[data-grid]'))
    grid?.focus({ preventScroll: true })
  }

  async function openCalendar () {
    now = write(new Date())
    const today = /** @type {Date} */ (read(now))
    go(chosen && chosen.getFullYear() >= FIRST_YEAR && chosen.getFullYear() <= LAST_YEAR ? chosen : today)
    view = 'days'
    open = true
    await tick()
    focusGrid()
  }

  /** @param {{ outside?: boolean }} [how] closed by a press outside, the focus stays where that press put it */
  function close ({ outside = false } = {}) {
    if (!open) return
    open = false
    if (!outside) main?.focus({ preventScroll: true })
  }

  /** Escape steps back from the months or the years to the days, and from the days closes the calendar. */
  function escape () {
    if (view !== 'days') setView('days')
    else close()
  }

  /** @param {string} next a day, or '' for no date */
  function choose (next) {
    if (next !== value) {
      value = next
      dispatch('change', next)
    }
    open = false
    main?.focus({ preventScroll: true })
  }

  /** @param {'days' | 'months' | 'years'} next */
  async function setView (next) {
    if (next === 'months') {
      pick = month
    } else if (next === 'years') {
      pick = year
      page = pageOf(year)
    } else {
      // Back on the days: the keyboard's day is one of the month now on show.
      const day = read(active)?.getDate() || 1
      active = write(dateOf(year, month, Math.min(day, daysIn(year, month))))
    }
    view = next
    await tick()
    focusGrid()
  }

  /** The arrows of the head: a month, a year or a page of years back or on. @param {1 | -1} direction */
  function turn (direction) {
    if (view === 'days') {
      go(shiftMonths(/** @type {Date} */ (read(active)), direction))
    } else if (view === 'months') {
      year = clampYear(year + direction)
    } else {
      const next = page + direction * YEARS_SHOWN
      if (next < FIRST_YEAR || next > LAST_YEAR) return
      page = next
      pick = clampYear(pick + direction * YEARS_SHOWN)
    }
  }

  /** A month or a year was chosen: the days of it are shown. @param {number} key */
  function take (key) {
    if (view === 'months') month = key
    else year = key
    setView('days')
  }

  /** The keyboard moves over the months or the years. @param {number} step */
  function movePick (step) {
    if (view === 'months') {
      const next = pick + step
      if (next < 0 || next > 11) {
        const other = year + (next < 0 ? -1 : 1)
        if (other < FIRST_YEAR || other > LAST_YEAR) return
        year = other
        pick = (next + 12) % 12
      } else {
        pick = next
      }
    } else {
      pick = clampYear(pick + step)
      page = pageOf(pick)
    }
  }

  /** A press on the calendar's days, months or years leaves the keyboard where it is: on the grid. @param {MouseEvent} event */
  function keepFocus (event) {
    event.preventDefault()
  }

  /** @param {KeyboardEvent} event */
  function taken (event) {
    event.preventDefault()
    event.stopPropagation()
  }

  /** On a TV remote (no Tab, no Page keys) Up from the grid's top row and Down from its bottom row leave the grid for the month
   * and year above it or Today and Clear below it, which it could not reach before (look of 3 Dec). A keyboard with a mouse keeps
   * turning the month there. @param {KeyboardEvent} event @param {boolean} top @param {boolean} bottom */
  function leavesGrid (event, top, bottom) {
    if (!(event.key === 'ArrowUp' ? top : event.key === 'ArrowDown' ? bottom : false)) return false
    return hasNoHover()
  }

  /** @param {KeyboardEvent} event */
  function dayKey (event) {
    const date = read(active)
    if (!date || event.altKey || event.ctrlKey || event.metaKey) return
    // The days' top and bottom rows: those a week up or down would leave the month on show from.
    if (leavesGrid(event, date.getDate() <= 7, date.getDate() + 7 > daysIn(year, month))) return
    const weekday = (date.getDay() + 6) % 7
    let next = null
    switch (event.key) {
      case 'ArrowLeft': next = shiftDays(date, -1); break
      case 'ArrowRight': next = shiftDays(date, 1); break
      case 'ArrowUp': next = shiftDays(date, -7); break
      case 'ArrowDown': next = shiftDays(date, 7); break
      case 'Home': next = shiftDays(date, -weekday); break
      case 'End': next = shiftDays(date, 6 - weekday); break
      case 'PageUp': next = shiftMonths(date, event.shiftKey ? -12 : -1); break
      case 'PageDown': next = shiftMonths(date, event.shiftKey ? 12 : 1); break
      case 'Enter':
      case ' ':
        taken(event)
        choose(active)
        return
      default: return
    }
    taken(event)
    go(next)
  }

  /** @param {KeyboardEvent} event */
  function pickKey (event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const row = picks.findIndex((each) => each.some((item) => item.key === pick))
    if (leavesGrid(event, row === 0, row === picks.length - 1)) return
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[event.key]
    if (step) {
      taken(event)
      movePick(step)
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      taken(event)
      turn(event.key === 'PageUp' ? -1 : 1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      taken(event)
      take(pick)
    }
  }
</script>

<div class='cal position-relative' class:open class:wrong bind:this={field}>
  <button bind:this={main} type='button' {id} data-focus-tier='row' class='cal-main tv-focus-input not-reactive d-flex align-items-center pointer' class:empty={!shown} aria-haspopup='dialog' aria-expanded={open} aria-label='{label}: {shown || placeholder}' on:click={() => (open ? close() : openCalendar())}>
    <span class='cal-icon d-flex flex-shrink-0' aria-hidden='true'><Calendar size='1.6rem' /></span>
    <span class='cal-value text-truncate'>{shown || placeholder}</span>
  </button>
  {#if shown}
    <button type='button' class='cal-side cal-clear tv-focus-pill not-reactive d-flex align-items-center justify-content-center pointer' aria-label='Clear the {label.toLowerCase()}' title='Clear' on:click={() => choose('')}><X size='1.5rem' /></button>
  {:else}
    <button type='button' class='cal-side cal-today tv-focus-pill not-reactive pointer' aria-label='Set the {label.toLowerCase()} to today' on:click={() => choose(write(new Date()))}>Today</button>
  {/if}
</div>
{#if open}
  <div bind:this={panel} class='cal-panel' role='dialog' aria-label='{label}: choose a date' out:popoverPop|global={{ duration: 110, out: true }} use:popover={{ anchor: field, close, escape }}>
    <div class='cal-head d-flex align-items-center'>
      <button type='button' class='cal-nav tv-focus-pill not-reactive d-flex align-items-center justify-content-center flex-shrink-0 pointer' aria-label={backName} title={backName} disabled={atStart} on:click={() => turn(-1)}><ChevronLeft size='1.6rem' /></button>
      <div class='cal-title d-flex align-items-center justify-content-center' aria-live='polite'>
        {#if view === 'days'}
          <button type='button' class='cal-jump tv-focus-pill not-reactive d-inline-flex align-items-center pointer' on:click={() => setView('months')}><span>{MONTHS[month]}</span><ChevronDown size='1.3rem' /></button>
          <button type='button' class='cal-jump tv-focus-pill not-reactive d-inline-flex align-items-center pointer' on:click={() => setView('years')}><span>{year}</span><ChevronDown size='1.3rem' /></button>
        {:else if view === 'months'}
          <button type='button' class='cal-jump tv-focus-pill not-reactive d-inline-flex align-items-center pointer' on:click={() => setView('years')}><span>{year}</span><ChevronDown size='1.3rem' /></button>
        {:else}
          <button type='button' class='cal-jump tv-focus-pill not-reactive d-inline-flex align-items-center pointer' on:click={() => setView('days')}><span>{page} – {page + YEARS_SHOWN - 1}</span></button>
        {/if}
      </div>
      <button type='button' class='cal-nav tv-focus-pill not-reactive d-flex align-items-center justify-content-center flex-shrink-0 pointer' aria-label={onName} title={onName} disabled={atEnd} on:click={() => turn(1)}><ChevronRight size='1.6rem' /></button>
    </div>
    {#if view === 'days'}
      <div class='cal-days not-reactive' data-grid role='grid' tabindex='0' aria-label='{MONTHS[month]} {year}' aria-activedescendant='{uid}-{active}' on:keydown={dayKey} on:mousedown={keepFocus}>
        <div class='cal-week' role='row'>
          {#each WEEKDAYS as weekday (weekday[0])}
            <span class='cal-weekday d-flex align-items-center justify-content-center' role='columnheader' aria-label={weekday[1]}>{weekday[0]}</span>
          {/each}
        </div>
        {#each weeks as week (week[0].key)}
          <div class='cal-week' role='row'>
            {#each week as cell (cell.key)}
              <button type='button' tabindex='-1' id='{uid}-{cell.key}' class='cal-day not-reactive pointer' class:outside={cell.outside} class:today={cell.key === now} class:chosen={cell.key === value} class:active={cell.key === active} role='gridcell' aria-selected={cell.key === value} aria-current={cell.key === now ? 'date' : undefined} aria-label={cell.name} on:click={() => choose(cell.key)}>{cell.day}</button>
            {/each}
          </div>
        {/each}
      </div>
    {:else}
      <div class='cal-picks not-reactive' data-grid role='grid' tabindex='0' aria-label={view === 'months' ? `Months of ${year}` : `Years ${page} to ${page + YEARS_SHOWN - 1}`} aria-activedescendant='{uid}-{view}-{pick}' on:keydown={pickKey} on:mousedown={keepFocus}>
        {#each picks as row (row[0].key)}
          <div class='cal-row' role='row'>
            {#each row as item (item.key)}
              <button type='button' tabindex='-1' id='{uid}-{view}-{item.key}' class='cal-pick not-reactive pointer' class:today={item.now} class:chosen={item.chosen} class:active={item.key === pick} role='gridcell' aria-selected={item.chosen} aria-label={item.name} on:click={() => take(item.key)}>{item.text}</button>
            {/each}
          </div>
        {/each}
      </div>
    {/if}
    <div class='cal-foot d-flex align-items-center justify-content-between'>
      <button type='button' class='cal-quick tv-focus-pill not-reactive pointer' on:click={() => choose(now)}>Today</button>
      <button type='button' class='cal-quick quiet tv-focus-pill not-reactive pointer' disabled={!value} on:click={() => choose('')}>Clear</button>
    </div>
  </div>
{/if}

<style>
  /* The field: the calendar on the left, the date, and at its right end "Today" while it is empty or the cross that clears it.
     The whole field is one button that opens the calendar; the small one lies over its end. */
  .cal {
    height: var(--field-height, 4.2rem);
  }
  .cal-main {
    gap: .9rem;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0 4.4rem 0 1.3rem;
    border: var(--base-border-width, 1px) solid var(--field-edge, transparent);
    border-radius: var(--field-radius, .5rem);
    background: var(--field-fill, hsla(var(--white-color-hsl), 0.05));
    color: hsl(var(--white-color-hsl));
    font-family: inherit;
    font-size: 1.4rem;
    font-variant-numeric: tabular-nums;
    line-height: 1.4;
    text-align: left;
    transition: background-color .15s ease, border-color .15s ease;
  }
  .cal-main.empty {
    padding-right: 7.6rem;
    color: var(--ink-muted);
  }
  .cal button, .cal button:hover, .cal-panel button, .cal-panel button:hover {
    scale: 1 !important;
  }
  .cal:hover .cal-main {
    border-color: var(--field-edge-hover, hsla(var(--white-color-hsl), 0.18));
    background: var(--field-fill-hover, hsla(var(--white-color-hsl), 0.08));
  }
  .cal.open .cal-main {
    border-color: var(--field-edge-focus, hsla(var(--white-color-hsl), 0.38));
    background: var(--field-fill-hover, hsla(var(--white-color-hsl), 0.08));
  }
  .cal.wrong .cal-main {
    border-color: var(--danger-border);
    background: hsla(var(--danger-fill-hsl), 0.1);
  }
  .cal-icon {
    color: hsla(var(--white-color-hsl), 0.5);
    transition: color .15s ease;
  }
  .cal:hover .cal-icon, .cal.open .cal-icon {
    color: hsla(var(--white-color-hsl), 0.9);
  }
  .cal.wrong .cal-icon {
    color: var(--danger-ink);
  }
  .cal-value {
    min-width: 0;
  }
  .cal-side {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 8;
    margin: auto 0;
    border: 0;
    border-radius: var(--base-border-radius, 0.4rem);
    transition: background-color .12s ease, color .12s ease;
  }
  :global(:root.tv) .cal-main:not(:disabled):focus,
  :global(:root.gamepad-nav) .cal-main:not(:disabled):focus {
    position: relative;
    z-index: 1 !important;
    outline: none !important;
    background: var(--tv-input-focus-bg) !important;
    color: var(--white-color) !important;
    border-color: transparent !important;
    box-shadow: inset 0 0 0 1px var(--hairline-focus) !important;
    transform: none !important;
  }
  :global(:root.tv) .cal-main:not(:disabled):focus .cal-icon,
  :global(:root.tv) .cal-main:not(:disabled):focus .cal-value,
  :global(:root.tv) .cal-main:not(:disabled):focus :global(svg),
  :global(:root.tv) .cal-main:not(:disabled):focus :global(span),
  :global(:root.gamepad-nav) .cal-main:not(:disabled):focus .cal-icon,
  :global(:root.gamepad-nav) .cal-main:not(:disabled):focus .cal-value,
  :global(:root.gamepad-nav) .cal-main:not(:disabled):focus :global(svg),
  :global(:root.gamepad-nav) .cal-main:not(:disabled):focus :global(span) {
    color: var(--white-color) !important;
  }
  .cal-clear {
    right: .5rem;
    width: 3.2rem;
    height: 3.2rem;
    padding: 0;
    background: transparent;
    color: hsla(var(--white-color-hsl), 0.5);
  }
  .cal-today {
    right: .7rem;
    height: 2.8rem;
    padding: 0 1rem;
    background: hsla(var(--white-color-hsl), 0.07);
    color: hsla(var(--white-color-hsl), 0.72);
    font-size: 1.2rem;
    font-weight: 600;
    line-height: 1;
  }
  @media (hover: hover) {
    .cal-clear:hover,
    .cal-today:hover {
      background: hsla(var(--white-color-hsl), 0.14);
      color: hsl(var(--white-color-hsl));
    }
  }
  .cal-clear:focus-visible,
  .cal-today:focus-visible {
    background: hsla(var(--white-color-hsl), 0.14);
    color: hsl(var(--white-color-hsl));
  }

  /* The calendar: the app's menu panel, drawn at the top of the page and placed by the popover action. */
  .cal-panel {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 100002;
    padding: 1.2rem;
    overflow-y: auto;
    overscroll-behavior: contain;
    border: var(--tip-border);
    /* The panel's hairline a little lighter than a menu's, so its edge still shows on the pure-black theme. */
    border-color: hsla(var(--white-color-hsl), 0.1);
    border-radius: .75rem;
    background: var(--tip-bg);
    box-shadow: var(--tip-shadow);
    color: hsla(var(--white-color-hsl), 0.9);
    font-size: 1.4rem;
    line-height: 1.4;
    text-align: left;
    cursor: auto;
    user-select: none;
    transform-origin: top left;
    animation: cal-in .14s cubic-bezier(.2, .8, .2, 1);
  }
  .cal-panel:global([data-side='top']) {
    transform-origin: bottom left;
    animation-name: cal-in-up;
  }
  :global(:root.tv) .cal-panel {
    animation: none !important;
  }
  @keyframes cal-in {
    from { opacity: 0; transform: translateY(-.4rem) scale(.98); }
    to { opacity: 1; transform: none; }
  }
  @keyframes cal-in-up {
    from { opacity: 0; transform: translateY(.4rem) scale(.98); }
    to { opacity: 1; transform: none; }
  }
  /* The keyboard's place in the calendar is a thin white focus ring. */
  :global(:root:not(.tv):not(.gamepad-nav)) .cal-panel button:focus-visible {
    box-shadow: inset 0 0 0 .2rem var(--white-color) !important;
  }

  .cal-head {
    gap: .4rem;
    margin-bottom: .8rem;
  }
  .cal-title {
    flex: 1 1 0;
    min-width: 0;
    gap: .2rem;
  }
  .cal-nav {
    width: 3rem;
    height: 3rem;
    padding: 0;
    border: 0;
    border-radius: var(--base-border-radius, 0.4rem);
    background: transparent;
    color: hsla(var(--white-color-hsl), 0.7);
    transition: background-color .12s ease, color .12s ease;
  }
  .cal-nav:not([disabled]):hover {
    background: hsla(var(--white-color-hsl), 0.09);
    color: hsl(var(--white-color-hsl));
  }
  .cal-nav[disabled] {
    opacity: .3;
    cursor: default;
  }
  .cal-jump {
    gap: .3rem;
    height: 3rem;
    padding: 0 .7rem;
    border: 0;
    border-radius: var(--base-border-radius, 0.4rem);
    background: transparent;
    color: hsl(var(--white-color-hsl));
    font-family: inherit;
    font-size: 1.4rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    white-space: nowrap;
    transition: background-color .12s ease;
  }
  .cal-jump:hover {
    background: hsla(var(--white-color-hsl), 0.09);
  }
  .cal-jump :global(svg) {
    color: hsla(var(--white-color-hsl), 0.45);
  }

  /* The days, and the months or years that take their place, fill the same room: the calendar does not jump as they change. */
  .cal-days, .cal-picks {
    width: 25rem;
    height: 24rem;
    outline: none;
  }
  .cal-days:focus-visible, .cal-picks:focus-visible {
    box-shadow: none !important;
  }
  .cal-week {
    display: grid;
    grid-template-columns: repeat(7, 3.4rem);
    gap: .2rem;
    margin-top: .2rem;
  }
  .cal-week:first-child {
    margin-top: 0;
  }
  .cal-weekday {
    height: 2.4rem;
    font-size: 1.05rem;
    font-weight: 600;
    letter-spacing: .06em;
    line-height: 1;
    text-transform: uppercase;
    color: hsla(var(--white-color-hsl), 0.42);
  }
  .cal-day, .cal-pick {
    padding: 0;
    border: 0;
    border-radius: var(--base-border-radius, 0.4rem);
    color: hsla(var(--white-color-hsl), 0.9);
    font-family: inherit;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    transition: background-color .1s ease, color .1s ease;
  }
  .cal-day {
    width: 3.4rem;
    height: 3.4rem;
    background: transparent;
    font-size: 1.35rem;
  }
  .cal-day.outside {
    opacity: .32;
  }
  .cal-picks {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    grid-template-rows: repeat(4, 1fr);
    gap: .6rem;
  }
  .cal-row {
    display: contents;
  }
  .cal-pick {
    background: hsla(var(--white-color-hsl), 0.04);
    font-size: 1.4rem;
    font-weight: 500;
  }
  .cal-day:hover, .cal-pick:hover {
    background: hsla(var(--white-color-hsl), 0.1);
    color: hsl(var(--white-color-hsl));
  }
  /* Today wears a hairline ring; the chosen day is the app's main button: light, with dark bold figures. */
  .cal-day.today, .cal-pick.today {
    box-shadow: inset 0 0 0 var(--base-border-width, 1px) hsla(var(--white-color-hsl), 0.42);
    font-weight: 700;
  }
  .cal-day.chosen, .cal-day.chosen:hover, .cal-pick.chosen, .cal-pick.chosen:hover {
    background: hsl(var(--white-color-hsl));
    box-shadow: none;
    color: hsl(var(--dark-color-hsl));
    font-weight: 700;
  }
  .cal-day.chosen.outside {
    opacity: .55;
  }
  :global(:root:not(.tv):not(.gamepad-nav)) .cal-days:focus-visible .cal-day.active,
  :global(:root:not(.tv):not(.gamepad-nav)) .cal-picks:focus-visible .cal-pick.active {
    box-shadow: inset 0 0 0 .2rem var(--white-color);
  }
  :global(:root:not(.tv):not(.gamepad-nav)) .cal-days:focus-visible .cal-day.chosen.active,
  :global(:root:not(.tv):not(.gamepad-nav)) .cal-picks:focus-visible .cal-pick.chosen.active {
    box-shadow: 0 0 0 .15rem var(--dark-color-light), 0 0 0 .35rem var(--white-color);
  }

  .cal-foot {
    margin-top: 1rem;
    padding-top: 1rem;
    border-top: var(--base-border-width, 1px) solid hsla(var(--white-color-hsl), 0.08);
  }
  .cal-quick {
    height: 2.8rem;
    padding: 0 1.1rem;
    border: 0;
    border-radius: var(--base-border-radius, 0.4rem);
    background: hsla(var(--white-color-hsl), 0.07);
    color: hsla(var(--white-color-hsl), 0.9);
    font-family: inherit;
    font-size: 1.25rem;
    font-weight: 600;
    line-height: 1;
    transition: background-color .12s ease, color .12s ease;
  }
  .cal-quick.quiet {
    background: transparent;
    color: hsla(var(--white-color-hsl), 0.6);
  }
  .cal-quick:not([disabled]):hover {
    background: hsla(var(--white-color-hsl), 0.13);
    color: hsl(var(--white-color-hsl));
  }
  .cal-quick[disabled] {
    opacity: .35;
    cursor: default;
  }

  /* On a touch screen every button in the calendar is a full finger's height, and the days grow with their grid, so a thumb
     hits the day it means; the grid still fits a 360-px phone (review of 4 Dec). The field's Today chip keeps its look and
     takes the field's full height to a press; the clear cross fills the field's right end. */
  @media (pointer: coarse) {
    .cal-clear {
      right: 0;
      width: var(--button-height);
      height: var(--button-height);
      max-height: 100%;
    }
    .cal-today::after {
      content: '';
      position: absolute;
      top: -.7rem;
      right: -.7rem;
      bottom: -.7rem;
      left: -.7rem;
    }
    /* The Today chip's word at the phone's reading size, the chip as wide as its word (review of 4 Dec). */
    .cal-today {
      width: auto;
      white-space: nowrap;
      font-size: 1.3rem;
    }
    /* The chip was still narrower than its word on a phone: at least as wide as the word, over every other width rule
       (review of 4 Dec). */
    .cal-side.cal-today {
      width: auto;
      min-width: max-content;
    }
    .cal-nav {
      width: var(--button-height);
      height: var(--button-height);
    }
    .cal-jump, .cal-quick {
      min-height: var(--button-height);
    }
    .cal-days, .cal-picks {
      width: 29.2rem;
      height: 27.6rem;
    }
    .cal-week {
      grid-template-columns: repeat(7, 4rem);
    }
    .cal-day {
      width: 4rem;
      height: 4rem;
    }
    /* The weekday heads were 9 pixels on a phone (review of 4 Dec). */
    .cal-weekday {
      font-size: 1.25rem;
    }
  }
  :global(:root.phone:not(.tv)) .cal-nav,
  :global(:root.phone:not(.tv)) .cal-jump,
  :global(:root.phone:not(.tv)) .cal-quick,
  :global(:root.phone:not(.tv)) .cal-clear {
    min-width: 36px;
    min-height: 36px;
  }
  :global(:root.phone:not(.tv)) .cal-today {
    min-height: var(--phone-touch-min, 36px);
  }
  :global(:root.phone:not(.tv)) .cal-day {
    width: 36px;
    height: 36px;
  }
  :global(:root.phone:not(.tv)) .cal-week {
    grid-template-columns: repeat(7, 36px);
  }
  :global(:root.phone:not(.tv)) .cal-days,
  :global(:root.phone:not(.tv)) .cal-picks {
    width: auto;
    height: auto;
  }
  :global(:root.phone:not(.tv)) .cal-panel {
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 24px);
    max-height: calc(100dvh - 24px);
    overflow-y: auto;
  }

  /* Native Android TV & gamepad calendar focus (button inversion uses shared .tv-focus-pill in common/styles/platforms.css). */
  :global(:root.tv) .cal-days:focus,
  :global(:root.tv) .cal-picks:focus,
  :global(:root.gamepad-nav) .cal-days:focus,
  :global(:root.gamepad-nav) .cal-picks:focus {
    outline: none !important;
    box-shadow: none !important;
  }
  :global(:root.tv) .cal-main:focus *,
  :global(:root.gamepad-nav) .cal-main:focus * {
    color: var(--tv-ink-focus) !important;
  }
  :global(:root.tv) .cal-panel button,
  :global(:root.tv) .cal-clear,
  :global(:root.tv) .cal-today {
    transition: transform var(--tv-in, 170ms) var(--tv-ease, cubic-bezier(0.2, 0.8, 0.2, 1)), background-color 110ms ease, color 110ms ease;
  }
  :global(:root.tv) .cal-panel button:focus,
  :global(:root.tv) .cal-clear:focus,
  :global(:root.tv) .cal-today:focus,
  :global(:root.gamepad-nav) .cal-panel button:focus,
  :global(:root.gamepad-nav) .cal-clear:focus,
  :global(:root.gamepad-nav) .cal-today:focus {
    box-shadow: var(--tv-shadow-disc) !important;
    transform: scale(var(--tv-scale-btn, 1.04));
  }
  :global(:root.tv) .cal-days:focus .cal-day.active,
  :global(:root.tv) .cal-picks:focus .cal-pick.active,
  :global(:root.gamepad-nav) .cal-days:focus .cal-day.active,
  :global(:root.gamepad-nav) .cal-picks:focus .cal-pick.active {
    background: var(--tv-surface-focus) !important;
    color: var(--tv-ink-focus) !important;
    box-shadow: none !important;
  }
  /* On a TV the field's Today chip at the TV's reading size, as wide as its word (review of 4 Dec). */
  :global(:root.tv) .cal-today {
    width: auto;
    white-space: nowrap;
    font-size: 1.35rem;
  }
  /* The weekday heads were 10 pixels on a TV (review of 4 Dec). */
  :global(:root.tv) .cal-weekday {
    font-size: 1.3rem;
  }

  /* A short touch or TV screen (a phone held sideways, a 960 x 540 TV): a tighter calendar, so a six-week month with its month,
     year, Today and Clear fits whole on the screen (look of 3 Dec). */
  @media (max-height: 560px) and (hover: none) {
    .cal-panel {
      padding: .8rem;
    }
    .cal-head {
      margin-bottom: .4rem;
    }
    .cal-days, .cal-picks {
      height: 21.4rem;
    }
    .cal-weekday {
      height: 2.2rem;
    }
    .cal-day {
      height: 3rem;
    }
    :global(:root.phone:not(.tv)) .cal-days,
    :global(:root.phone:not(.tv)) .cal-picks {
      height: auto;
    }
    :global(:root.phone:not(.tv)) .cal-day {
      width: 36px;
      height: 36px;
    }
    .cal-foot {
      margin-top: .6rem;
      padding-top: .6rem;
    }
  }
  @media (max-height: 560px) {
    :global(:root.tv) .cal-panel {
      padding: .8rem;
    }
    :global(:root.tv) .cal-head {
      margin-bottom: .4rem;
    }
    :global(:root.tv) .cal-days, :global(:root.tv) .cal-picks {
      height: 21.4rem;
    }
    :global(:root.tv) .cal-weekday {
      height: 2.2rem;
    }
    :global(:root.tv) .cal-day {
      height: 3rem;
    }
    :global(:root.tv) .cal-foot {
      margin-top: .6rem;
      padding-top: .6rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .cal-panel {
      animation: none;
    }
  }
</style>
