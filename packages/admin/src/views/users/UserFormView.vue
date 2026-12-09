<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApiClient } from '../../composables/useApiClient'
import { usePermission } from '../../composables/usePermission'
import { useNotification } from '../../composables/useNotification'
import { useAuthStore } from '../../stores/auth'
import { useUsersStore } from '../../stores/users'
import { useSchemaStore } from '../../stores/schema'
import type { UserResponse } from '../../stores/users'
import ConfirmDialog from '../../components/shared/ConfirmDialog.vue'

const route = useRoute()
const router = useRouter()
const api = useApiClient()
const { can, rolesBelow } = usePermission()
const notify = useNotification()
const authStore = useAuthStore()
const usersStore = useUsersStore()
const schemaStore = useSchemaStore()

// ── Mode ──────────────────────────────────────────────────────────────────────

const routeId = computed(() => route.params.id as string | undefined)
const isEdit = computed(() => !!routeId.value)
const isOwnProfile = computed(() => authStore.id === routeId.value)

// The API lets an edit, a password reset or a delete through only when your
// role ranks above the target's current role, so your own account and those of
// your peers and superiors are read-only. A role dropped from roles.json has no
// rank, and the API lets you move the user off it.
const loadedRole = ref('')
const outranksTarget = computed(() => {
  const target = schemaStore.getRoleByName(loadedRole.value)
  return !target || target.hierarchy_level > authStore.hierarchyLevel
})
const readOnly = computed(() => isEdit.value && (isOwnProfile.value || !outranksTarget.value))
// The API refuses a password reset or a delete on such a role; only moving the
// user to a known role gets through.
const unrankedTarget = computed(() => isEdit.value && !!loadedRole.value && !schemaStore.getRoleByName(loadedRole.value))
// Only a role below yours can be given, and a removed role can't be sent back.
const roleAssignable = computed(() => rolesBelow().some(r => r.name === selectedRole.value))
const roleLabel = computed(() => schemaStore.getRoleByName(loadedRole.value)?.label ?? loadedRole.value)

// ── Form state ────────────────────────────────────────────────────────────────

const email = ref('')
const selectedRole = ref('')
const loading = ref(isEdit.value)
const saving = ref(false)
const formError = ref('')
// Set when the user can't be loaded; the page then offers no form or actions,
// since every one of them would fail.
const loadError = ref('')

// Shown once after successful user creation.
const temporaryPassword = ref<string | null>(null)
const copied = ref(false)

// Password reset result.
const resetPassword = ref<string | null>(null)
const resetting = ref(false)

const showDeleteConfirm = ref(false)

// ── Load user (edit mode) ─────────────────────────────────────────────────────

// Bumped on every load. The router reuses this page when the id changes, so a
// request started for one user can answer while another's page is showing: each
// load and action notes the page it started on and checks it after the await.
let page = 0

// Loads the page for `id`, or resets it to create mode without one. The user is
// always fetched: the list's copy may be stale, or the user deleted since.
async function load(id: string | undefined) {
  const started = ++page
  loadError.value = ''
  saving.value = false
  resetting.value = false
  formError.value = ''
  temporaryPassword.value = null
  resetPassword.value = null
  showDeleteConfirm.value = false
  email.value = ''
  loadedRole.value = ''

  if (!id) {
    // Create mode: default role to first available below current user.
    selectedRole.value = rolesBelow()[0]?.name ?? ''
    loading.value = false
    return
  }

  selectedRole.value = ''
  loading.value = true
  const res = await api.get<UserResponse>(`/users/${id}`)
  // A later load owns the page now.
  if (started !== page) return
  loading.value = false
  if (res.ok) {
    email.value = res.data.email
    selectedRole.value = res.data.role
    loadedRole.value = res.data.role
    usersStore.setUser(res.data)
  } else {
    if (res.error.code === 'NOT_FOUND') usersStore.removeUser(id)
    loadError.value = res.error.message
  }
}

onMounted(() => load(routeId.value))

// The router reuses this page when only the id changes, so onMounted doesn't run again.
watch(routeId, (id, previous) => {
  if (id !== previous) void load(id)
})

// ── Submit ────────────────────────────────────────────────────────────────────

async function onSubmit() {
  // No Save button on a read-only page, but Enter in the email field still submits.
  if (readOnly.value) return
  formError.value = ''
  saving.value = true
  const started = page
  const sentEmail = email.value.trim()

  if (isEdit.value) {
    // Edit: patch email and role.
    const res = await api.patch<UserResponse>(`/users/${routeId.value!}`, {
      email: sentEmail,
      role: selectedRole.value,
    })
    if (started !== page) {
      // You left the page: keep the list current, and say how it went.
      if (res.ok) {
        usersStore.setUser(res.data)
        notify.success(`Saved ${res.data.email}.`)
      } else {
        notify.error(`Couldn't save ${sentEmail}: ${res.error.message}`)
      }
      return
    }
    saving.value = false
    if (!res.ok) {
      formError.value = res.error.message
      return
    }
    usersStore.setUser(res.data)
    loadedRole.value = res.data.role
    notify.success('User updated.')
  } else {
    // Create: POST and show temp password.
    const res = await api.post<UserResponse & { temporary_password?: string }>('/users', {
      email: sentEmail,
      role: selectedRole.value,
    })
    if (started !== page) {
      // The temporary password is shown only on this page, and you left it.
      if (res.ok) {
        usersStore.setUser(res.data)
        notify.warning(`Created ${res.data.email}, but you left the page before their temporary password arrived. Reset their password to get a new one.`)
      } else {
        notify.error(`Couldn't create ${sentEmail}: ${res.error.message}`)
      }
      return
    }
    saving.value = false
    if (!res.ok) {
      formError.value = res.error.message
      return
    }
    usersStore.setUser(res.data)
    temporaryPassword.value = res.data.temporary_password ?? null
    notify.success('User created.')
  }
}

// ── Copy to clipboard ─────────────────────────────────────────────────────────

async function copyPassword(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => { copied.value = false }, 2000)
  } catch {
    // Fallback: select the input text.
  }
}

// ── Reset password ────────────────────────────────────────────────────────────

async function doResetPassword() {
  if (!routeId.value) return
  resetting.value = true
  const started = page
  const target = email.value
  const res = await api.post<{ temporary_password: string }>(`/users/${routeId.value}/reset-password`, {})
  if (started !== page) {
    // Never show the password on another user's page.
    if (res.ok) {
      notify.warning(`Reset the password for ${target}, but you left the page before its temporary password arrived. Reset it again to get a new one.`)
    } else {
      notify.error(`Couldn't reset the password for ${target}: ${res.error.message}`)
    }
    return
  }
  resetting.value = false
  if (res.ok) {
    resetPassword.value = res.data.temporary_password
    copied.value = false
  } else {
    notify.error(res.error.message)
  }
}

// ── Delete ────────────────────────────────────────────────────────────────────

async function doDelete() {
  showDeleteConfirm.value = false
  const id = routeId.value
  if (!id) return
  saving.value = true
  const started = page
  const target = email.value
  const res = await api.del(`/users/${id}`)
  if (res.ok) usersStore.removeUser(id)
  if (started !== page) {
    if (res.ok) notify.success(`Deleted ${target}.`)
    else notify.error(`Couldn't delete ${target}: ${res.error.message}`)
    return
  }
  saving.value = false
  if (!res.ok) {
    formError.value = res.error.message
    return
  }
  void router.push({ name: 'user-list' })
}

// ── Page title ────────────────────────────────────────────────────────────────

const pageTitle = computed(() => isEdit.value ? (email.value || 'Edit user') : 'New user')
</script>

<template>
  <!-- Loading -->
  <div v-if="loading" class="flex items-center justify-center py-20">
    <span
      class="inline-block h-6 w-6 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent"
      aria-hidden="true"
    />
  </div>

  <!-- Load failed -->
  <div v-else-if="loadError" class="py-12 text-center">
    <p class="text-sm text-gray-500" role="alert">{{ loadError }}</p>
    <button
      type="button"
      class="mt-4 text-sm text-indigo-600 hover:text-indigo-800"
      @click="router.push({ name: 'user-list' })"
    >
      ← Back to users
    </button>
  </div>

  <div v-else class="mx-auto max-w-lg">
    <!-- Header -->
    <div class="mb-6 flex items-start justify-between gap-4">
      <h1 class="text-[26px] font-bold tracking-tight text-ink">{{ pageTitle }}</h1>

      <div class="flex shrink-0 items-center gap-2">
        <!-- Reset password -->
        <button
          v-if="can('users:edit') && isEdit && !readOnly && !unrankedTarget"
          type="button"
          :disabled="resetting"
          class="rounded-md px-3 py-2 text-[13px] font-semibold text-[#3D3D52] ring-1 ring-inset ring-gray-300 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          @click="doResetPassword"
        >
          {{ resetting ? 'Resetting…' : 'Reset password' }}
        </button>

        <!-- Delete -->
        <button
          v-if="can('users:delete') && isEdit && !readOnly && !unrankedTarget"
          type="button"
          :disabled="saving"
          class="rounded-md px-3 py-2 text-sm font-medium text-red-600 ring-1 ring-inset ring-red-300 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
          @click="showDeleteConfirm = true"
        >
          Delete
        </button>
      </div>
    </div>

    <!-- Temporary password box (shown once after creation) -->
    <div
      v-if="temporaryPassword"
      class="mb-5 rounded-md border border-amber-200 bg-amber-50 p-4"
      role="alert"
    >
      <p class="mb-2 text-sm font-medium text-amber-800">
        User created. Share this temporary password — it will not be shown again.
      </p>
      <div class="flex items-center gap-2">
        <input
          :value="temporaryPassword"
          type="text"
          readonly
          class="flex-1 rounded-md border border-amber-200 bg-white px-3 py-1.5 font-mono text-sm"
        />
        <button
          type="button"
          class="shrink-0 rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700"
          @click="copyPassword(temporaryPassword)"
        >
          {{ copied ? 'Copied!' : 'Copy' }}
        </button>
      </div>
    </div>

    <!-- Reset password box (shown after password reset) -->
    <div
      v-if="resetPassword"
      class="mb-5 rounded-md border border-amber-200 bg-amber-50 p-4"
      role="alert"
    >
      <p class="mb-2 text-sm font-medium text-amber-800">
        Password reset. Share this temporary password — it will not be shown again.
      </p>
      <div class="flex items-center gap-2">
        <input
          :value="resetPassword"
          type="text"
          readonly
          class="flex-1 rounded-md border border-amber-200 bg-white px-3 py-1.5 font-mono text-sm"
        />
        <button
          type="button"
          class="shrink-0 rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700"
          @click="copyPassword(resetPassword)"
        >
          {{ copied ? 'Copied!' : 'Copy' }}
        </button>
      </div>
    </div>

    <!-- Form -->
    <form class="space-y-5" novalidate @submit.prevent="onSubmit">
      <!-- Email -->
      <div>
        <label for="user-email" class="block text-[13px] font-semibold text-[#3D3D52]">Email</label>
        <input
          id="user-email"
          v-model="email"
          type="email"
          required
          autocomplete="email"
          :readonly="readOnly"
          :disabled="saving"
          class="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:cursor-not-allowed disabled:opacity-60"
        />
      </div>

      <!-- Read-only: role shown, not editable -->
      <div v-if="readOnly">
        <p class="block text-[13px] font-semibold text-[#3D3D52]">Role</p>
        <p class="mt-1 text-sm text-ink">{{ roleLabel }}</p>
        <p v-if="isOwnProfile" class="mt-4 text-sm text-gray-500">
          You can't edit your own account. To change your email or role, ask another user who outranks you.
        </p>
        <p v-else class="mt-4 text-sm text-gray-500">
          Your role doesn't rank above this user's, so you can't edit their account. To change it, ask a user who outranks them.
        </p>
      </div>

      <!-- Role picker -->
      <div v-else>
        <label for="user-role" class="block text-[13px] font-semibold text-[#3D3D52]">Role</label>
        <select
          id="user-role"
          v-model="selectedRole"
          :disabled="saving || rolesBelow().length === 0"
          class="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <option value="" disabled>Select a role</option>
          <option
            v-for="r in rolesBelow()"
            :key="r.name"
            :value="r.name"
          >
            {{ r.label }}
          </option>
        </select>
        <p v-if="rolesBelow().length === 0" class="mt-1 text-xs text-gray-400">
          No assignable roles available.
        </p>
      </div>

      <!-- Form error -->
      <p v-if="formError" class="text-sm text-red-600" role="alert">{{ formError }}</p>

      <!-- Submit -->
      <button
        v-if="isEdit ? can('users:edit') && !readOnly : can('users:create')"
        type="submit"
        :disabled="saving || !email.trim() || !roleAssignable"
        class="w-full rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {{ saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create user' }}
      </button>
    </form>

    <!-- Delete confirmation -->
    <ConfirmDialog
      v-if="showDeleteConfirm"
      message="Are you sure you want to delete this user? This action cannot be undone."
      :on-confirm="doDelete"
      :on-cancel="() => (showDeleteConfirm = false)"
    />
  </div>
</template>
