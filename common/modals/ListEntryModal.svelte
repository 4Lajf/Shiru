<script>
  import { onDestroy } from 'svelte'
  import { X } from 'lucide-svelte'
  import DialogShell from '@/components/DialogShell.svelte'
  import Scoring from '@/components/Scoring.svelte'
  import SmartImage from '@/components/visual/SmartImage.svelte'
  import { anilistClient } from '@/modules/providers/anilist/anilist.js'
  import { formatMap } from '@/modules/anime/anime.js'
  import { mediaCache, fromCache } from '@/modules/cache.js'
  import Helper from '@/modules/providers/helper.js'
  import { listEditorMedia, closeListEditor } from '@/modules/listEditorPanel.js'
  import { cutText } from '@/modules/lib/cutText.js'

  let editorOpen = false
  let lastMediaId = null

  $: rawMedia = $listEditorMedia
  $: liveMedia = rawMedia ? fromCache($mediaCache, mediaCache.value[rawMedia.id] ?? rawMedia) : null
  $: open = Boolean(liveMedia?.id)

  $: if (liveMedia?.id && liveMedia.id !== lastMediaId) {
    lastMediaId = liveMedia.id
    editorOpen = true
  } else if (!liveMedia?.id && lastMediaId !== null) {
    lastMediaId = null
    editorOpen = false
  }

  $: if (open && !editorOpen) {
    closeListEditor()
  }

  $: title = liveMedia ? (anilistClient.title(liveMedia) || 'This show') : ''
  $: listSourceLabel = Helper.isAniAuth() ? 'AniList' : (Helper.isMalAuth() ? 'MyAnimeList' : 'Local list')
  $: formatText = liveMedia?.format ? (formatMap[liveMedia.format] || liveMedia.format) : ''
  $: yearText = liveMedia?.seasonYear || liveMedia?.startDate?.year || ''
  $: subtitle = [listSourceLabel, yearText, formatText].filter(Boolean).join(' · ')
  $: bannerArt = liveMedia?.bannerImage || liveMedia?.coverImage?.extraLarge || liveMedia?.coverImage?.large || ''
  $: posterArt = [liveMedia?.coverImage?.large, liveMedia?.coverImage?.medium, './no_image_cover.jpg']

  function close () {
    editorOpen = false
    closeListEditor()
  }

  onDestroy(() => {
    editorOpen = false
  })
</script>

{#if open && liveMedia}
  <DialogShell
    modalShow={true}
    ariaLabel='Edit list entry for {title}'
    scrimLabel='Close list editor'
    maxWidth='72rem'
    sheetOnPhone={true}
    flexColumn={true}
    overflowHidden={true}
    padless={true}
    dialogClass='list-entry-modal'
    onScrimClick={close}
  >
    <header class='le-head'>
      {#if bannerArt}
        <div class='le-head-art' aria-hidden='true'>
          <SmartImage class='le-head-banner' images={[bannerArt]} />
        </div>
      {/if}
      <button
        type='button'
        class='ui-btn ui-btn-ghost ui-btn-icon le-head-close'
        aria-label='Close list editor'
        title='Close (Esc)'
        on:click={close}
      >
        <X size='1.7rem' strokeWidth='2.25' />
      </button>
      <div class='le-head-inner'>
        <div class='le-head-poster'>
          <SmartImage class='cover-img w-full h-full' color={liveMedia?.coverImage?.color || 'var(--tertiary-color)'} images={posterArt} />
        </div>
        <div class='le-head-text'>
          <h2 class='le-head-title' use:cutText>{title}</h2>
          {#if subtitle}
            <div class='le-head-sub'>
              <span>{subtitle}</span>
            </div>
          {/if}
        </div>
      </div>
    </header>
    <div class='le-scroll'>
      <Scoring inline embedded media={liveMedia} bind:open={editorOpen} />
    </div>
  </DialogShell>
{/if}

<style>
  :global(.list-entry-modal) {
    max-height: min(88vh, 82rem) !important;
  }
  @supports (height: 100dvh) {
    :global(.list-entry-modal) {
      max-height: min(88dvh, 82rem) !important;
    }
  }
  .le-head {
    position: relative;
    flex-shrink: 0;
    overflow: hidden;
    padding: 1.8rem 1.8rem 1.2rem;
  }
  .le-head-art {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    pointer-events: none;
    overflow: hidden;
  }
  .le-head-art :global(.le-head-banner) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center 28%;
    opacity: 0.34;
    -webkit-mask-image: linear-gradient(to bottom, hsla(var(--black-color-hsl), 0.9) 0%, hsla(var(--black-color-hsl), 0.42) 62%, transparent 100%);
    mask-image: linear-gradient(to bottom, hsla(var(--black-color-hsl), 0.9) 0%, hsla(var(--black-color-hsl), 0.42) 62%, transparent 100%);
  }
  .le-head-close {
    position: absolute;
    top: 1.1rem;
    right: 1.2rem;
    z-index: 2;
  }
  .le-head-inner {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: flex-end;
    gap: 1.4rem;
    padding-right: 3.8rem;
  }
  .le-head-poster {
    width: 5.4rem;
    height: 7.7rem;
    flex-shrink: 0;
    overflow: hidden;
    border-radius: var(--media-radius, 0px);
    box-shadow: 0 4px 16px hsla(var(--black-color-hsl), 0.5);
  }
  .le-head-text {
    min-width: 0;
    flex: 1 1 auto;
    padding-bottom: 0.15rem;
  }
  .le-head-title {
    margin: 0;
    font-size: 1.8rem;
    font-weight: 700;
    line-height: 1.22;
    color: var(--ink-strong);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .le-head-sub {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-top: 0.45rem;
    font-size: 1.25rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--ink-muted);
  }
  .le-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  .le-scroll :global(.editor-card.embedded) {
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .le-scroll :global(.editor-card.embedded .editor-bar),
  .le-scroll :global(.editor-card.embedded .editor-body),
  .le-scroll :global(.editor-card.embedded .editor-section),
  .le-scroll :global(.editor-card.embedded .editor-foot) {
    padding-left: 1.8rem;
    padding-right: 1.8rem;
  }
  .le-scroll :global(.editor-card.embedded .editor-body) {
    padding-top: 0.9rem;
  }
  :global(:root.phone) .le-scroll :global(.editor-card.embedded .editor-bar),
  :global(:root.phone) .le-scroll :global(.editor-card.embedded .editor-body),
  :global(:root.phone) .le-scroll :global(.editor-card.embedded .editor-section),
  :global(:root.phone) .le-scroll :global(.editor-card.embedded .editor-foot) {
    padding-left: 16px;
    padding-right: 16px;
  }
  :global(:root.phone) :global(.list-entry-modal > .sheet-handle-row) {
    position: relative;
    z-index: 2;
    background: transparent !important;
  }
  :global(:root.phone) .le-head {
    margin-top: -26px;
    padding: 30px 16px 12px;
  }
  :global(:root.phone) .le-head-close {
    display: none;
  }
  :global(:root.phone) .le-head-inner {
    padding-right: 0;
    gap: 12px;
  }
  :global(:root.phone) .le-head-poster {
    width: 52px;
    height: 74px;
  }
  :global(:root.phone) .le-head-title {
    font-size: 16px;
    line-height: 20px;
  }
  :global(:root.phone) .le-head-sub {
    margin-top: 4px;
    font-size: 12.5px;
    gap: 6px;
  }
  :global(:root.tv) .le-head-art :global(.le-head-banner) {
    opacity: 0.28;
  }
</style>
