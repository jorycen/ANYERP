<template>
  <section v-show="active" class="workspace-pane" :inert="!active" role="tabpanel"
    :aria-label="title" @input.capture="noteEdit" @change.capture="noteEdit">
    <div ref="host" class="dialog-host"></div>
    <main v-if="host" class="el-main main-content">
      <router-view :route="location" />
    </main>
  </section>
</template>

<script setup>
import { computed, provide, ref, shallowReactive, watch } from 'vue'
import { routeLocationKey } from 'vue-router'
import { tabHostKey } from '../utils/workspaceTabs.mjs'

const props = defineProps({ location: Object, active: Boolean, title: String })
const host = ref(null)
// Pages sharing one component must not observe a sibling tab's route or query.
const localRoute = shallowReactive({ ...props.location })
watch(() => props.location, next => Object.assign(localRoute, next), { flush: 'sync' })
provide(routeLocationKey, localRoute)
provide(tabHostKey, { host, active: computed(() => props.active) })

const edited = new WeakSet()
function noteEdit(event) {
  if (event.target.closest('.erp-query-field, .filter-bar, .filter-row, .search-form, .filters, .query-bar')) return
  const editor = event.target.closest('[role="dialog"], .el-drawer, form, .el-table__body, [contenteditable="true"]')
  if (editor?.matches('.el-table__body') && event.target.matches('[type=checkbox], [type=radio]')) return
  if (editor) edited.add(editor)
}
function hasChanges() {
  const pane = host.value?.parentElement
  if (!pane) return false
  return [...pane.querySelectorAll('[role="dialog"], .el-drawer, form, .el-table__body, [contenteditable="true"]')].some(node => {
    for (let parent = node; parent && parent !== pane; parent = parent.parentElement) {
      if (parent.style.display === 'none') return false
    }
    if (edited.has(node)) return true
    return node.matches('[role="dialog"], .el-drawer') &&
      !!node.querySelector('input:not([disabled]), textarea:not([disabled]), [contenteditable="true"], .el-form, .el-upload')
  })
}
defineExpose({ hasChanges })
</script>

<style scoped>
.workspace-pane { position: relative; min-height: 0; min-width: 0; flex: 1; contain: layout paint; display: flex; }
.main-content { min-width: 0; overflow: auto; padding: 20px; background: var(--erp-canvas); }
.dialog-host :deep(.el-dialog) { max-width: calc(100% - 24px); }
.dialog-host :deep(.el-dialog.is-fullscreen) { max-width: 100%; }
@media (max-width: 1024px) { .main-content { padding: 12px; } }
@media (max-width: 680px) { .main-content { padding: 8px; } }
</style>
