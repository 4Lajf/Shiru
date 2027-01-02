<script context='module'>
  let count = 0
</script>

<script>
  import { createEventDispatcher, tick } from 'svelte'
  import { Check, ChevronDown, Search, X } from 'lucide-svelte'
  import { popover } from '@/modules/lib/popover.js'
  import { hasNoHover } from '@/modules/lib/noHover.js'
  import { popoverPop } from '@/modules/motion.js'
  import { cutText } from '@/modules/lib/cutText.js'

  /** One choice out of a few: a field that opens a menu of the app's own, the chosen one ticked.
   * `variant='field'` matches modal editor fields (Scoring.svelte, 4.2rem tall, inheriting `--field-*`).
   * `variant='control'` matches standard app form controls (3.2rem tall, inheriting caller utility classes like `bg-dark`, `bg-dark-light`, `w-160`). */
  /** @type {string | number} */
  export let value
  /** @type {{ value: string | number, label: string, empty?: boolean, group?: string, style?: string, disabled?: boolean, hidden?: boolean }[]} */
  export let options = []
  /** What the field reads while nothing is chosen (or when the chosen option is marked `empty`). */
  export let placeholder = 'Choose'
  export let id = undefined
  /** What is being chosen, for the names read out ("Status"). */
  export let label = 'Choice'
  /** The keyboard starts on this field when it appears. */
  export let autofocus = false
  export let disabled = false
  /** Show a filter input at the top of the popover list (ideal for long lists like genres or years). */
  export let searchable = false
  /** Placeholder text inside the filter input when `searchable` is true. */
  export let searchPlaceholder = 'Filter…'
  /** @type {'field' | 'control'} */
  export let variant = 'field'
  /** Optional tooltip text for the trigger button. */
  export let title = undefined
  let className = ''
  export { className as class }
  let styleAttr = ''
  export { styleAttr as style }

  const dispatch = createEventDispatcher()
  const uid = `menu-${++count}`
  let open = false
  let searchText = ''
  /** The row the keyboard or the pointer is on (index into `filteredOptions`). */
  let active = 0
  /** @type {HTMLButtonElement} */
  let main
  /** @type {HTMLElement} */
  let list
  /** @type {HTMLInputElement | null} */
  let searchEl = null

  $: visibleOptions = options.filter((option) => !option.hidden)
  $: searchQuery = searchable ? searchText.trim().toLowerCase() : ''
  $: filteredOptions = searchQuery
    ? visibleOptions.filter((option) => String(option.label || '').toLowerCase().includes(searchQuery))
    : visibleOptions
  $: chosen = options.find((option) => option.value === value)
  $: isEmpty = !chosen || !!chosen.empty
  $: displayLabel = !chosen ? placeholder : (chosen.empty ? (placeholder || chosen.label) : chosen.label)

  $: if (disabled && open) close({ outside: true })

  function scrollActiveIntoView () {
    const el = list?.querySelector(`#${CSS.escape(`${uid}-${active}`)}`)
    el?.scrollIntoView({ block: 'nearest' })
  }

  async function openMenu () {
    if (disabled) return
    dispatch('open')
    searchText = ''
    const found = visibleOptions.findIndex((option) => option.value === value && !option.disabled)
    const fallback = visibleOptions.findIndex((option) => !option.disabled)
    active = found !== -1 ? found : Math.max(0, fallback)
    open = true
    await tick()
    const gamepadMode = typeof document !== 'undefined' && document.documentElement?.classList?.contains('gamepad-nav')
    if (searchable && !hasNoHover() && !gamepadMode) {
      searchEl?.focus({ preventScroll: true })
    } else {
      list?.focus({ preventScroll: true })
    }
    scrollActiveIntoView()
  }

  const isNavMode = () => typeof document !== 'undefined' && (
    document.documentElement.classList.contains('tv') ||
    document.documentElement.classList.contains('gamepad-nav')
  )

  /** @param {{ outside?: boolean, byPointer?: boolean }} [how] closed by a press outside or mouse pick on desktop, avoid painting a keyboard focus ring on the trigger */
  function close ({ outside = false, byPointer = false } = {}) {
    if (!open) return
    open = false
    searchText = ''
    if (!outside && (!byPointer || isNavMode())) main?.focus({ preventScroll: true })
  }

  /** @param {{ value: string | number, label: string, disabled?: boolean }} option @param {{ byPointer?: boolean }} [how] */
  function choose (option, { byPointer = false } = {}) {
    if (!option || option.disabled) return
    if (option.value !== value) {
      value = option.value
      dispatch('change', value)
    }
    close({ byPointer })
  }

  /** @param {number} from @param {1 | -1} step */
  function nextEnabled (from, step) {
    for (let i = from + step; i >= 0 && i < filteredOptions.length; i += step) {
      if (!filteredOptions[i].disabled) return i
    }
    return -1
  }

  function onSearchInput () {
    const first = filteredOptions.findIndex((option) => !option.disabled)
    active = first !== -1 ? first : 0
  }

  /** @param {KeyboardEvent} event */
  function onSearchKeyDown (event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!filteredOptions.length) return
      event.preventDefault()
      event.stopPropagation()
      const last = filteredOptions.length - 1
      const next = event.key === 'ArrowDown'
        ? nextEnabled(active, 1)
        : nextEnabled(active <= 0 ? last + 1 : active, -1)
      if (next !== -1) {
        active = next
        scrollActiveIntoView()
      }
      return
    }
    if (event.key === 'Enter' && filteredOptions.length) {
      event.preventDefault()
      event.stopPropagation()
      const pick = filteredOptions[active] && !filteredOptions[active].disabled
        ? filteredOptions[active]
        : filteredOptions.find((option) => !option.disabled)
      if (pick) choose(pick)
    }
  }

  /** @param {KeyboardEvent} event */
  function key (event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'ArrowUp' && active <= 0 && searchable && searchEl) {
      event.preventDefault()
      event.stopPropagation()
      searchEl.focus({ preventScroll: true })
      return
    }
    const last = filteredOptions.length - 1
    let next = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = nextEnabled(active, 1)
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = nextEnabled(active, -1)
    else if (event.key === 'Home' || event.key === 'PageUp') next = nextEnabled(-1, 1)
    else if (event.key === 'End' || event.key === 'PageDown') next = nextEnabled(last + 1, -1)
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      choose(filteredOptions[active])
      return
    } else if (!searchable && event.key.length === 1 && filteredOptions.length) {
      // A letter goes to the next row that starts with it.
      const letter = event.key.toLowerCase()
      const order = filteredOptions.map((_, index) => (active + 1 + index) % filteredOptions.length)
      next = order.find((index) => !filteredOptions[index].disabled && filteredOptions[index].label.toLowerCase().startsWith(letter)) ?? -1
    }
    if (next === -1) return
    event.preventDefault()
    event.stopPropagation()
    active = next
    scrollActiveIntoView()
  }

  /** A press on a row leaves the keyboard where it is: on the menu. @param {MouseEvent} event */
  function keepFocus (event) {
    event.preventDefault()
  }

  /** @param {HTMLElement} node */
  function focusWhenShown (node) {
    // A frame later: the window this field is in may be moved to the top of the page as it opens, and a moved element loses the focus.
    if (autofocus) requestAnimationFrame(() => { if (document.contains(node)) node.focus({ preventScroll: true }) })
  }
</script>

<!-- A field the window focuses as it opens is that window's main control: a remote coming back into the window lands on it (review of 4 Dec). -->
<button data-focus-tier='pill'
  bind:this={main}
  type='button'
  {id}
  {disabled}
  {title}
  style={styleAttr || undefined}
  class='menu-main not-reactive d-flex align-items-center {className}'
  class:pointer={!disabled}
  class:menu-control={variant === 'control'}
  class:open
  class:empty={isEmpty}
  aria-haspopup='listbox'
  aria-expanded={open}
  aria-label='{label}: {displayLabel}'
  on:click={(e) => (open ? close({ byPointer: e.detail !== 0 }) : openMenu())}
  use:focusWhenShown
  data-dpad-entry={autofocus ? '' : undefined}
>
  <span class='menu-value text-truncate' use:cutText>{displayLabel}</span>
  <span class='menu-chevron d-flex flex-shrink-0' aria-hidden='true'><ChevronDown size={variant === 'control' ? '1.5rem' : '1.7rem'} /></span>
</button>
{#if open}
  <div class='menu-panel' class:is-searchable={searchable} out:popoverPop|global={{ duration: 110, out: true }} use:popover={{ anchor: main, close, matchWidth: true }}>
    {#if searchable}
      <div class='menu-search-wrap'>
        <Search size='1.4rem' class='menu-search-icon' aria-hidden='true' />
        <input
          bind:this={searchEl}
          type='search'
          class='menu-search no-bubbles'
          autocomplete='off'
          spellcheck='false'
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          bind:value={searchText}
          on:input={onSearchInput}
          on:keydown={onSearchKeyDown}
        />
        {#if searchText}
          <button type='button' class='menu-search-clear not-reactive' aria-label='Clear filter' on:click={() => { searchText = ''; onSearchInput(); searchEl?.focus({ preventScroll: true }) }}>
            <X size='1.4rem' strokeWidth='2.4' />
          </button>
        {/if}
      </div>
    {/if}
    <div bind:this={list} class='menu-list not-reactive' role='listbox' tabindex='0' aria-label={label} aria-activedescendant={filteredOptions.length ? `${uid}-${active}` : undefined} on:keydown={key} on:mousedown={keepFocus}>
      {#if filteredOptions.length}
        {#each filteredOptions as option, index (`${option.group || ''}:${String(option.value)}:${index}`)}
          {#if option.group && option.group !== filteredOptions[index - 1]?.group}
            <div class='menu-group text-truncate' role='presentation' use:cutText>{option.group}</div>
          {/if}
          <button
            type='button'
            tabindex='-1'
            id='{uid}-{index}'
            disabled={option.disabled}
            style={option.style || undefined}
            class='menu-item not-reactive d-flex align-items-center'
            class:pointer={!option.disabled}
            class:active={index === active}
            class:chosen={option.value === value}
            role='option'
            aria-selected={option.value === value}
            on:click={(e) => choose(option, { byPointer: e.detail !== 0 })}
            on:mouseenter={() => { if (!option.disabled) active = index }}
          >
            <span class='menu-text text-truncate' use:cutText>{option.label}</span>
            <span class='menu-check d-flex flex-shrink-0' aria-hidden='true'>
              {#if option.value === value}<Check size='1.5rem' strokeWidth='2.75' />{/if}
            </span>
          </button>
        {/each}
      {:else}
        <div class='menu-empty'>No matches</div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .menu-main {
    gap: 1rem;
    width: 100%;
    min-width: 0;
    height: var(--field-height, 4.2rem);
    margin: 0;
    padding: 0 1.2rem 0 1.3rem;
    border: var(--base-border-width, 1px) solid var(--field-edge, transparent);
    border-radius: var(--field-radius, .5rem);
    background: var(--field-fill, hsla(var(--white-color-hsl), 0.05));
    color: hsl(var(--white-color-hsl));
    font-family: inherit;
    font-size: 1.4rem;
    font-weight: 600;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
    text-align: left;
    transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease;
  }
  .menu-main.empty {
    color: var(--ink-muted);
  }
  @media (hover: hover) {
    .menu-main:not(.menu-control):not(:disabled):hover {
      scale: 1 !important;
      border-color: var(--field-edge-hover, hsla(var(--white-color-hsl), 0.18));
      background: var(--field-fill-hover, hsla(var(--white-color-hsl), 0.08));
    }
  }
  .menu-main:not(.menu-control).open {
    border-color: var(--field-edge-focus, hsla(var(--white-color-hsl), 0.38));
    background: var(--field-fill-hover, hsla(var(--white-color-hsl), 0.08));
  }
  .menu-main:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    scale: 1 !important;
  }

  /* Standard app form-control variant (matches base .form-control height, radius, typography and surface classes). */
  .menu-main.menu-control {
    gap: .6rem;
    height: var(--input-height, 3.2rem);
    padding: 0 var(--input-horizontal-padding, .8rem);
    border: 0;
    border-radius: var(--input-border-radius, .4rem);
    background-color: var(--dark-color);
    color: var(--dm-input-text-color, hsl(var(--white-color-hsl)));
  }
  .menu-main.menu-control.empty {
    color: var(--ink-muted);
  }
  @media (hover: hover) {
    .menu-main.menu-control:not(:disabled):hover {
      scale: 1 !important;
      box-shadow: inset 0 0 0 1px hsla(var(--white-color-hsl), 0.14);
    }
  }
  .menu-main.menu-control.open {
    box-shadow: inset 0 0 0 1px hsla(var(--white-color-hsl), 0.28);
  }

  .menu-value {
    flex: 1 1 0;
    min-width: 0;
  }
  .menu-chevron {
    color: hsla(var(--white-color-hsl), 0.48);
    transition: color .15s ease, transform .15s ease;
  }
  @media (hover: hover) {
    .menu-main:not(:disabled):hover .menu-chevron {
      color: hsla(var(--white-color-hsl), 0.9);
    }
  }
  .menu-main.open .menu-chevron {
    color: hsla(var(--white-color-hsl), 0.9);
    transform: rotate(180deg);
  }
  :global(:root.phone) .menu-main {
    position: relative;
    min-height: 36px;
    border-radius: 0.4rem;
    font-size: 13px;
  }
  :global(:root.phone) .menu-main::after {
    content: '';
    position: absolute;
    top: -4px;
    right: -2px;
    bottom: -4px;
    left: -2px;
  }
  :global(:root.phone) .menu-chevron :global(svg) {
    width: 16px;
    height: 16px;
  }
  :global(:root.phone) .menu-main:not(:disabled):active {
    background: var(--phone-surface-2, var(--dark-color-very-light)) !important;
  }
  :global(:root.phone) .menu-main.bg-dark-very-light:not(:disabled):active {
    background: var(--gray-color-light) !important;
  }
  /* Native Android TV & desktop gamepad trigger focus (panel & row styles live in common/styles/primitives.css under .menu-panel).
     Fields never zoom on focus (R256), matching CustomDropdown and text inputs on one unified row. */
  :global(:root.tv) .menu-main,
  :global(:root.gamepad-nav) .menu-main {
    transition: background-color var(--tv-color-dur, 110ms) ease, color var(--tv-color-dur, 110ms) ease;
  }
  :global(:root.tv) .menu-main:not(:disabled):focus,
  :global(:root.gamepad-nav) .menu-main:not(:disabled):focus {
    outline: none !important;
    background: var(--tv-input-focus-bg) !important;
    color: var(--white-color) !important;
    border-color: transparent !important;
    box-shadow: inset 0 0 0 1px var(--hairline-focus) !important;
    transform: none !important;
  }
  :global(:root.tv) .menu-main:not(:disabled):focus :global(svg),
  :global(:root.tv) .menu-main:not(:disabled):focus :global(span),
  :global(:root.gamepad-nav) .menu-main:not(:disabled):focus :global(svg),
  :global(:root.gamepad-nav) .menu-main:not(:disabled):focus :global(span) {
    color: var(--white-color) !important;
  }
</style>
