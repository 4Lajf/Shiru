<script>
  // The note editor: one window for the whole app, opened for a show from its page, its right-click menu or the Library's side
  // panel (`openNoteEditor`). A note is one short line (the chip on the show's cards) and, when wanted, more lines under it.
  // A line used before is one press: no typing, which on a TV means no on-screen keyboard.
  import { onDestroy } from 'svelte'
  import { X, ChevronDown, StickyNote } from 'lucide-svelte'
  import { registerBackOverlay } from '@/modules/navigation.js'
  import { anilistClient } from '@/modules/providers/anilist/anilist.js'
  import { SUPPORTS } from '@/modules/support.js'
  import { smoothSlide } from '@/modules/motion.js'
  import DialogShell from '@/components/DialogShell.svelte'
  import {
    MAX_NOTE_LENGTH,
    noteEditorState,
    closeNoteEditor,
    saveAnimeNote,
    getKnownNoteLabels,
    parseAnimeNote,
    composeAnimeNote,
    normalizeNoteKey,
    liveNoteOf
  } from '@/modules/animeNotes.js'
  import { cutText } from '@/modules/lib/cutText.js'

  const SUGGESTIONS_SHOWN = 8
  // Read more than are shown, so typing can find a line that is not among the most used.
  const SUGGESTIONS_READ = 40

  /** @type {any} */
  let media = null
  let label = ''
  let details = ''
  let detailsOpen = false
  /** The show's note as it was when the editor opened, written the way a save writes it. */
  let original = ''
  /** The label was typed in: only then do the suggestions narrow to it. */
  let typed = false
  let saving = false
  /** @type {Array<{ label: string, key: string, count: number, hue: { name: string, hex: string } }>} */
  let known = []
  let openedAt = 0
  /** @type {HTMLInputElement | null} */
  let labelEl = null

  $: open = !!$noteEditorState?.media
  $: if ($noteEditorState?.media && $noteEditorState.openedAt !== openedAt) start($noteEditorState)
  $: if (!open && openedAt) openedAt = 0

  /** @param {{ media: any, openedAt: number }} state */
  function start (state) {
    openedAt = state.openedAt
    media = state.media
    const parsed = parseAnimeNote(liveNoteOf(media))
    original = composeAnimeNote(parsed.label, parsed.details)
    label = parsed.label
    details = parsed.details
    detailsOpen = !!parsed.details
    typed = false
    saving = false
    known = getKnownNoteLabels([], { limit: SUGGESTIONS_READ })
  }

  $: title = media ? (anilistClient.title(media) || 'This show') : ''
  $: hadNote = !!original
  $: labelKey = normalizeNoteKey(label)
  $: suggestions = known
    .filter((item) => !typed || !labelKey || item.key.includes(labelKey))
    .slice(0, SUGGESTIONS_SHOWN)
  // The other lines are kept while their field is folded away: folding hides them, it does not delete them.
  $: composed = composeAnimeNote(label, details)
  $: canSave = !saving && (hadNote || !!composed)

  function close ({ back = false } = {}) {
    if (saving) return
    closeNoteEditor({ back })
  }

  /** @param {string} text the whole note; '' takes it away */
  async function save (text) {
    if (saving || !media) return
    if (text === original) {
      closeNoteEditor()
      return
    }
    saving = true
    const show = media
    try {
      const res = await saveAnimeNote(show, text)
      if (!res?.ok) return
      closeNoteEditor()
    } finally {
      saving = false
    }
  }

  /** A line used before: it becomes the note's first line (the other lines stay), saved at once. @param {string} text */
  function pick (text) {
    label = text
    typed = false
    save(composeAnimeNote(text, details))
  }

  function toggleDetails () {
    detailsOpen = !detailsOpen
  }

  /** @param {KeyboardEvent} event */
  function onLabelKey (event) {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    if (canSave) save(composed)
  }

  /** Ctrl + Enter saves from the larger field, where Enter alone is a new line. @param {KeyboardEvent} event */
  function onDetailsKey (event) {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
    event.preventDefault()
    if (canSave) save(composed)
  }

  // Where the keyboard and the remote start: on a TV the first line used before (one press tags the show), else a non-input
  // button so we never call raw `.focus()` on a text `<input>` on TV (which bypasses dpadNavigate's deferred-edit guard and pops
  // up the Android TV IME); on desktop/phone, focus the label input.
  function focusStart (node) {
    requestAnimationFrame(() => {
      if (!node.isConnected) return
      let target = labelEl
      if (SUPPORTS.isTV) {
        target = node.querySelector('.suggestion[data-dpad-entry]') ||
          node.querySelector('.note-body button:not([disabled])') ||
          node.querySelector('.note-close')
      }
      if (target instanceof HTMLElement) {
        target.focus({ preventScroll: true })
        if (target === labelEl) labelEl?.select()
      }
    })
  }

  // Escape closes this window only: caught before the show's page or any other window under it hears it.
  function onKey (/** @type {KeyboardEvent} */ event) {
    if (!open || event.key !== 'Escape') return
    event.stopImmediatePropagation()
    event.preventDefault()
    close({ back: true })
  }

  let unregBack = null
  $: if (open) {
    if (!unregBack) unregBack = registerBackOverlay(() => { close({ back: true }); return true })
  } else if (unregBack) {
    unregBack()
    unregBack = null
  }
  onDestroy(() => { unregBack?.(); unregBack = null })
</script>

<svelte:window on:keydown|capture={onKey} />
{#if open && media}
  <DialogShell
    modalShow={true}
    zIndex={100000}
    maxWidth='46rem'
    sheetOnPhone={true}
    flexColumn={true}
    overflowHidden={true}
    padless={true}
    dialogClass='note-dialog'
    ariaLabel='Note for {title}'
    scrimLabel='Close'
    onScrimClick={close}
  >
    {#key openedAt}
      <div class='note-shell d-flex flex-column mw-0 flex-1 overflow-hidden' use:focusStart>
        <header class='note-head d-flex align-items-center'>
          <span class='note-head-icon d-flex flex-shrink-0' aria-hidden='true'><StickyNote size='1.7rem' /></span>
          <div class='note-title text-truncate' title={title} data-tip-overflow use:cutText={'.note-shell'}>{title}</div>
          <button type='button' class='ui-btn ui-btn-ghost ui-btn-icon note-close flex-shrink-0' aria-label='Close' title='Close' on:click={close}><X size='1.65rem' strokeWidth='2.5' /></button>
        </header>

        <div class='note-body'>
          <input
            type='text'
            class='ui-input note-field'
            aria-label='Note'
            placeholder='e.g. With Sarah'
            autocomplete='off'
            spellcheck='false'
            maxlength={MAX_NOTE_LENGTH}
            bind:this={labelEl}
            bind:value={label}
            on:input={() => { typed = true }}
            on:keydown={onLabelKey} />

          {#if suggestions.length}
            <div class='note-section'>
              <div class='note-caption'>Used before</div>
              <div class='suggestions d-flex flex-wrap'>
                {#each suggestions as item, index (item.key)}
                  <button
                    type='button'
                    class='ui-note-chip suggestion tv-focus-pill pointer'
                    class:on={item.key === labelKey}
                    style:--note-hue={item.hue.hex}
                    aria-pressed={item.key === labelKey}
                    data-dpad-entry={index === 0 ? '' : undefined}
                    disabled={saving}
                    on:click={() => pick(item.label)}
                  ><span class='text-truncate'>{item.label}</span></button>
                {/each}
              </div>
            </div>
          {/if}

          <div class='note-section'>
            <button type='button' class='ui-btn ui-btn-ghost details-toggle tv-focus-pill pointer' class:on={detailsOpen} aria-expanded={detailsOpen} on:click={toggleDetails}>
              <ChevronDown size='1.5rem' class='details-chevron' />
              <span>{details.trim() ? 'Details' : 'Add details'}</span>
            </button>
            {#if detailsOpen}
              <textarea
                transition:smoothSlide={{ duration: 170 }}
                class='ui-textarea note-field note-details'
                aria-label='Details'
                rows='3'
                maxlength={MAX_NOTE_LENGTH}
                bind:value={details}
                on:keydown={onDetailsKey}></textarea>
            {/if}
          </div>
        </div>

        <footer class='note-foot d-flex align-items-center'>
          {#if hadNote}
            <button type='button' class='ui-btn ui-btn-danger-quiet note-btn' disabled={saving} on:click={() => save('')}>Clear</button>
          {/if}
          <button type='button' class='ui-btn ui-btn-quiet note-btn ml-auto' disabled={saving} on:click={close}>Cancel</button>
          <button type='button' class='ui-btn ui-btn-primary note-btn note-save' disabled={!canSave} on:click={() => save(composed)}>Save</button>
        </footer>
      </div>
    {/key}
  </DialogShell>
{/if}

<style>
  .note-shell {
    min-height: 0;
    color: var(--ink-control);
    text-align: left;
    white-space: normal;
  }

  .note-head {
    flex: none;
    gap: .9rem;
    padding: 1.5rem 1.4rem 1.2rem 1.8rem;
  }
  .note-head-icon {
    color: var(--ink-muted);
  }
  .note-title {
    flex: 1 1 0;
    min-width: 0;
    font-size: 1.65rem;
    font-weight: 700;
    line-height: 1.3;
    color: var(--ink-strong);
  }
  .note-close {
    --ui-btn-height: 3.2rem;
  }

  .note-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: .2rem 1.8rem 1.8rem;
  }
  .note-section {
    margin-top: 1.4rem;
  }
  .note-caption {
    margin-bottom: .7rem;
    font-size: 1.25rem;
    font-weight: 600;
    line-height: 1.5rem;
    color: var(--ink-muted);
  }
  .note-field {
    height: 3.8rem;
    margin: 0;
    border: 0;
    border-radius: var(--base-border-radius, 0.4rem);
    background-color: var(--surface-canvas);
    color: var(--ink-strong);
  }
  .note-field::placeholder {
    color: var(--ink-placeholder);
  }
  @media (hover: hover) {
    .note-field:hover {
      box-shadow: inset 0 0 0 1px hsla(var(--white-color-hsl), 0.14);
    }
  }
  .note-field:focus {
    box-shadow: inset 0 0 0 1px hsla(var(--white-color-hsl), 0.24);
  }
  .note-details {
    height: auto;
    min-height: 8.4rem;
    max-height: 24rem;
    margin-top: .8rem;
    padding: .9rem 1.2rem;
    line-height: 1.5;
    resize: vertical;
  }
  .note-details::-webkit-resizer {
    background: linear-gradient(135deg, transparent 0 52%, hsla(var(--white-color-hsl), 0.22) 52% 60%, transparent 60% 72%, hsla(var(--white-color-hsl), 0.22) 72% 80%, transparent 80%);
  }

  /* A line used before, in the colour its chip has on the show's cards. */
  .suggestions {
    gap: .7rem;
  }
  .suggestion {
    min-width: 0;
    max-width: 100%;
    height: 3.2rem;
    padding: 0 1.1rem;
    font-size: 1.3rem;
    line-height: 1.3;
  }
  .suggestion[disabled] {
    opacity: .5;
    cursor: default;
  }

  .details-toggle {
    --ui-btn-height: 2.8rem;
    --ui-btn-px: 0.7rem;
    --ui-btn-gap: 0.45rem;
    --ui-btn-font-size: 1.3rem;
    --ui-btn-font-weight: 600;
    margin-left: -.55rem;
  }
  .details-toggle :global(.details-chevron) {
    flex-shrink: 0;
    transform: rotate(-90deg);
    transition: transform .15s ease;
  }
  .details-toggle.on :global(.details-chevron) {
    transform: rotate(0deg);
  }

  .note-foot {
    flex: none;
    gap: .8rem;
    padding: 1.2rem 1.8rem 1.5rem;
    border-top: var(--base-border-width, 1px) solid var(--hairline-subtle);
  }
  .note-btn {
    flex: none;
    --ui-btn-height: 3.4rem;
    --ui-btn-px: 1.5rem;
    --ui-btn-font-size: 1.35rem;
    --ui-btn-font-weight: 600;
  }
  .note-save {
    --ui-btn-min-width: 8.8rem;
  }

  @media (max-width: 640px) {
    .note-head {
      padding: 1.6rem 1rem 1.2rem 1.6rem;
    }
    .note-body {
      padding: .4rem 1.6rem 1.6rem;
    }
    .note-foot {
      padding: 1.2rem 1.6rem 1.4rem;
    }
  }
  /* A finger: fields, chips and buttons a finger's size. */
  @media (pointer: coarse) {
    .note-field:not(.note-details) {
      height: 5rem;
    }
    .note-close {
      --ui-btn-height: var(--button-height, 3.4rem);
    }
    .note-btn {
      --ui-btn-height: max(3.8rem, var(--button-height, 3.8rem));
    }
    .suggestion {
      height: 4rem;
      font-size: 1.4rem;
    }
    .details-toggle {
      --ui-btn-height: 4rem;
      --ui-btn-font-size: 1.4rem;
    }
    .note-caption {
      font-size: 1.3rem;
    }
  }
  /* A TV: read from the sofa + native TV Tier 2/3 focus treatments. */
  :global(:root.tv) .suggestion {
    font-size: 1.45rem;
  }
  :global(:root.tv) .details-toggle {
    --ui-btn-font-size: 1.45rem;
    --ui-btn-px: 0.85rem;
    --ui-btn-radius: var(--base-border-radius, 0.4rem);
  }
  :global(:root.tv) .note-caption {
    font-size: 1.35rem;
  }
  :global(:root.tv) .suggestion,
  :global(:root.tv) .details-toggle {
    transition: transform var(--tv-in, 170ms) var(--tv-ease, cubic-bezier(0.2, 0.8, 0.2, 1)), opacity 140ms ease, background-color 110ms ease, color 110ms ease;
  }
  :global(:root.tv) .suggestion:not([disabled]):focus,
  :global(:root.tv) .details-toggle:focus,
  :global(:root.gamepad-nav) .suggestion:not([disabled]):focus,
  :global(:root.gamepad-nav) .details-toggle:focus {
    transform: scale(var(--tv-scale-btn, 1.04));
  }
  @media (hover: none) and (pointer: none) {
    .suggestion {
      font-size: 1.45rem;
    }
    .details-toggle {
      --ui-btn-font-size: 1.45rem;
    }
    .note-caption {
      font-size: 1.35rem;
    }
  }
  :global(:root.phone) .note-close {
    --ui-btn-height: 36px;
  }
  :global(:root.phone:not(.gamepad-nav)) .note-field:focus {
    outline: none !important;
    box-shadow: none !important;
    border: 1.5px solid var(--hairline-focus) !important;
  }
  :global(:root.phone) .note-foot {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  :global(:root.phone) .note-btn {
    --ui-btn-height: 36px;
    --ui-btn-font-size: 13px;
  }
  :global(:root.phone) .note-save {
    flex: 1 1 auto;
    --ui-btn-font-size: 13.5px;
    --ui-btn-font-weight: 600;
  }
</style>
