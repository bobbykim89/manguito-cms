<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { MediaItem } from '@bobbykim/manguito-cms-core'
import { useApiClient } from '../../composables/useApiClient'
import { usePermission } from '../../composables/usePermission'
import { useNotification } from '../../composables/useNotification'
import { useMediaStore } from '../../stores/media'
import ConfirmDialog from '../../components/shared/ConfirmDialog.vue'

const route = useRoute()
const router = useRouter()
const api = useApiClient()
const { can } = usePermission()
const notify = useNotification()
const mediaStore = useMediaStore()

const id = computed(() => route.params.id as string)

const item = ref<MediaItem | null>(null)
const loading = ref(true)
const loadError = ref('')
const altText = ref('')
const savingAlt = ref(false)
const deleting = ref(false)
const showDeleteConfirm = ref(false)

const isPdf = computed(() => item.value?.mime_type === 'application/pdf')

function formatSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`
  return `${bytes} B`
}

function formatDate(dateStr: string | Date | unknown): string {
  if (!dateStr) return '—'
  return new Date(String(dateStr)).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

// Bumped on every load. The router reuses this page when the id changes, so a
// request started for one item can answer while another's page is showing: each
// load and action notes the page it started on and checks it after the await.
let page = 0

// Loads the item for `id`. It's always fetched: the library's copy may be
// stale, or the item deleted since.
async function load(itemId: string) {
  const started = ++page
  loading.value = true
  loadError.value = ''
  showDeleteConfirm.value = false
  savingAlt.value = false
  deleting.value = false
  item.value = null
  const res = await api.get<MediaItem>(`/media/${itemId}`)
  // A later load owns the page now.
  if (started !== page) return
  loading.value = false
  if (res.ok) {
    item.value = res.data
    altText.value = res.data.alt ?? ''
    mediaStore.setItem(res.data)
  } else if (res.error.code === 'NOT_FOUND') {
    mediaStore.removeItem(itemId)
    loadError.value = 'Media item not found.'
  } else {
    loadError.value = res.error.message
  }
}

onMounted(() => load(id.value))

// The router reuses this page when only the id changes, so onMounted doesn't run again.
watch(id, (next, previous) => {
  if (next !== previous) void load(next)
})

async function saveAlt() {
  if (!item.value) return
  savingAlt.value = true
  const started = page
  const res = await api.patch<MediaItem>(`/media/${item.value.id}`, { alt: altText.value.trim() })
  if (res.ok) mediaStore.setItem(res.data)
  if (started !== page) {
    // You left the page: the store is current, so only say how it went.
    if (res.ok) notify.success('Alt text saved.')
    else notify.error(res.error.message)
    return
  }
  savingAlt.value = false
  if (res.ok) {
    item.value = res.data
    notify.success('Alt text saved.')
  } else {
    notify.error(res.error.message)
  }
}

async function doDelete() {
  if (!item.value) return
  showDeleteConfirm.value = false
  deleting.value = true
  const started = page
  const itemId = item.value.id
  const res = await api.del(`/media/${itemId}`)
  if (res.ok) mediaStore.removeItem(itemId)
  if (started !== page) {
    if (res.ok) notify.success('Media item deleted.')
    else notify.error(res.error.message)
    return
  }
  deleting.value = false
  if (!res.ok) {
    notify.error(res.error.message)
    return
  }
  void router.push({ name: 'media-library' })
}

const canDelete = computed(() => item.value !== null && item.value.reference_count === 0)
const deleteTooltip = computed(() =>
  canDelete.value
    ? undefined
    : `This file is referenced by ${item.value?.reference_count ?? 0} item${(item.value?.reference_count ?? 0) !== 1 ? 's' : ''} and cannot be deleted.`
)
</script>

<template>
  <!-- Loading -->
  <div v-if="loading" class="flex items-center justify-center py-20">
    <span
      class="inline-block h-6 w-6 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent"
      aria-hidden="true"
    />
  </div>

  <div v-else-if="!item" class="py-12 text-center text-sm text-gray-500" role="alert">
    {{ loadError || 'Media item not found.' }}
  </div>

  <div v-else class="mx-auto max-w-2xl space-y-6">
    <!-- Back link -->
    <button
      type="button"
      class="text-sm text-indigo-600 hover:text-indigo-800"
      @click="router.back()"
    >
      ← Back to library
    </button>

    <!-- Preview -->
    <div class="overflow-hidden rounded-2xl border border-card-border shadow-[0_1px_2px_rgba(24,24,48,0.04),0_8px_22px_rgba(24,24,48,0.04)] bg-white">
      <img
        v-if="item.type === 'image'"
        :src="item.url"
        :alt="item.alt ?? ''"
        class="max-h-96 w-full object-contain"
      />
      <!-- Videos play inline; the CSP already allows media from storage hosts. -->
      <video
        v-else-if="item.type === 'video'"
        :src="item.url"
        controls
        preload="metadata"
        class="max-h-96 w-full bg-black object-contain"
      >
        Your browser cannot play this video.
      </video>
      <!--
        PDFs and other files are opened in a new tab rather than embedded: an
        <iframe> to the storage host would need a frame-src CSP exception on
        every admin route, and a link needs none.
      -->
      <div v-else class="flex h-48 flex-col items-center justify-center gap-3">
        <div class="text-6xl text-gray-300" aria-hidden="true">📄</div>
        <a
          :href="item.url"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-700 hover:border-indigo-300 hover:bg-indigo-100"
        >
          {{ isPdf ? 'Open PDF in new tab' : 'Open file in new tab' }}
          <span aria-hidden="true">↗</span>
        </a>
      </div>
    </div>

    <!-- Metadata -->
    <div class="rounded-2xl border border-card-border shadow-[0_1px_2px_rgba(24,24,48,0.04),0_8px_22px_rgba(24,24,48,0.04)] bg-white p-5">
      <h2 class="mb-4 text-sm font-semibold uppercase tracking-wide text-gray-500">Metadata</h2>
      <dl class="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
        <div>
          <dt class="text-gray-500">Type</dt>
          <dd class="mt-0.5 font-medium text-gray-800">{{ item.mime_type }}</dd>
        </div>
        <div>
          <dt class="text-gray-500">Size</dt>
          <dd class="mt-0.5 font-medium text-gray-800">{{ formatSize(item.file_size) }}</dd>
        </div>
        <div v-if="item.width && item.height">
          <dt class="text-gray-500">Dimensions</dt>
          <dd class="mt-0.5 font-medium text-gray-800">{{ item.width }} × {{ item.height }}px</dd>
        </div>
        <div v-if="item.duration">
          <dt class="text-gray-500">Duration</dt>
          <dd class="mt-0.5 font-medium text-gray-800">{{ item.duration }}s</dd>
        </div>
        <div>
          <dt class="text-gray-500">Uploaded</dt>
          <dd class="mt-0.5 font-medium text-gray-800">{{ formatDate(item.created_at) }}</dd>
        </div>
        <div>
          <dt class="text-gray-500">References</dt>
          <dd class="mt-0.5 font-medium text-gray-800">
            {{ item.reference_count }} content item{{ item.reference_count !== 1 ? 's' : '' }}
          </dd>
        </div>
      </dl>
    </div>

    <!-- Alt text -->
    <div class="rounded-2xl border border-card-border shadow-[0_1px_2px_rgba(24,24,48,0.04),0_8px_22px_rgba(24,24,48,0.04)] bg-white p-5">
      <h2 class="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">Alt text</h2>
      <textarea
        v-model="altText"
        rows="3"
        :disabled="savingAlt"
        placeholder="Describe this file for screen readers and SEO"
        class="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:cursor-not-allowed disabled:opacity-60"
      />
      <div class="mt-3 flex justify-end">
        <button
          type="button"
          :disabled="savingAlt"
          class="rounded-[11px] bg-indigo-600 px-4 py-2.5 text-[13.5px] font-semibold text-white shadow-[0_3px_10px_rgba(91,87,232,0.3)] transition-all hover:bg-indigo-700 hover:shadow-[0_6px_18px_rgba(91,87,232,0.4)] disabled:cursor-not-allowed disabled:opacity-50"
          @click="saveAlt"
        >
          {{ savingAlt ? 'Saving…' : 'Save alt text' }}
        </button>
      </div>
    </div>

    <!-- Danger zone -->
    <div v-if="can('media:delete')" class="rounded-lg border border-red-200 bg-white p-5">
      <h2 class="mb-1 text-sm font-semibold uppercase tracking-wide text-red-500">Danger zone</h2>
      <p class="mb-3 text-sm text-gray-500">
        Permanently deletes this file from storage. This cannot be undone.
      </p>

      <!-- Wrapper needed for title on a disabled button in some browsers -->
      <span :title="deleteTooltip">
        <button
          type="button"
          :disabled="!canDelete || deleting"
          class="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
          @click="showDeleteConfirm = true"
        >
          {{ deleting ? 'Deleting…' : 'Delete file' }}
        </button>
      </span>

      <p v-if="!canDelete" class="mt-2 text-xs text-gray-400">
        {{ deleteTooltip }}
      </p>
    </div>

    <!-- Delete confirmation -->
    <ConfirmDialog
      v-if="showDeleteConfirm"
      message="Permanently delete this file? This action cannot be undone."
      :on-confirm="doDelete"
      :on-cancel="() => (showDeleteConfirm = false)"
    />
  </div>
</template>
