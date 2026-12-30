<template>
  <nav class="workspace-bar" aria-label="工作标签页">
    <div ref="strip" class="workspace-strip" role="tablist" @wheel="scrollStrip">
      <div v-for="tab in tabs" :key="tab.path" class="workspace-item"
        :class="{ current: tab.path === route.path }" @contextmenu.prevent="openMenu($event, tab)">
        <button type="button" role="tab" :aria-selected="tab.path === route.path"
          :title="title(tab)" @click="activate(tab)" @mousedown.middle.prevent
          @auxclick.middle="close(tab, 'one')" @keydown.delete="close(tab, 'one')">
          <el-icon v-if="tab.path === '/'"><House /></el-icon>{{ title(tab) }}
        </button>
        <button v-if="tab.path !== '/'" type="button" class="remove-tab"
          :aria-label="'关闭' + title(tab)" @click="close(tab, 'one')"><el-icon><Close /></el-icon></button>
      </div>
    </div>
    <el-dropdown trigger="click" @command="handleCommand" @visible-change="visible => { if (visible) selected = current }">
      <button class="more-tabs" aria-label="标签页操作" title="标签页操作"><el-icon><ArrowDown /></el-icon></button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item v-for="item in actions" :key="item.key" :command="item.key"
            :disabled="!targets(current, item.key).length">{{ item.label }}</el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </nav>
  <div v-if="popup" class="menu-mask" @mousedown.self="popup = null" @contextmenu.prevent="popup = null">
    <div class="workspace-menu" role="menu" :style="popup">
      <button v-for="item in actions" :key="item.key" role="menuitem"
        :disabled="!targets(selected, item.key).length" @click="handleCommand(item.key)">{{ item.label }}</button>
    </div>
  </div>
  <template v-for="tab in tabs" :key="tab.path">
    <WorkspacePane v-if="tab.location && (!queryOnly || ['/sales/order', '/sales/mall-query'].includes(tab.path))" :ref="el => bindPane(tab.path, el)" :title="title(tab)"
      :active="tab.path === route.path" :location="tab.location" />
  </template>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import WorkspacePane from './WorkspacePane.vue'
import { closeTargets, neighbor, menuEntries, savedPaths } from '../utils/workspaceTabs.mjs'
import { getUserInfo } from '../utils/user'

const props = defineProps({ menus: Array, titles: Object, queryOnly: Boolean })
const route = useRoute()
const router = useRouter()
const entries = computed(() => menuEntries(props.menus))
const user = getUserInfo()
const account = user.staffId || user.staff_id || user.userId || user.user_id || user.id
const storageKey = account ? 'anyerp:workspace:' + account : ''
const tabs = shallowRef([{ path: '/' }])
const current = computed(() => tabs.value.find(t => t.path === route.path))
const selected = shallowRef(null)
const popup = ref(null)
const strip = ref(null)
const panes = new Map()
const actions = [
  { key: 'one', label: '关闭当前' }, { key: 'others', label: '关闭其他' },
  { key: 'left', label: '关闭左侧' }, { key: 'right', label: '关闭右侧' },
  { key: 'all', label: '全部关闭' }
]
function title(tab) {
  return entries.value.find(m => m.path === tab.path)?.name || props.titles[tab.path] || tab.location?.name || tab.path
}
function bindPane(path, instance) {
  if (instance) panes.set(path, instance)
  else panes.delete(path)
}
function link(path) {
  return tabs.value.find(t => t.path === path)?.location?.fullPath
}
function activate(tab) {
  if (tab.path !== route.path) router.push(tab.location?.fullPath || entries.value.find(m => m.path === tab.path)?.target || tab.path)
}
function reveal() {
  nextTick(() => strip.value?.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
}
let restored = false
function persist() {
  if (!storageKey || !restored) return
  try { sessionStorage.setItem(storageKey, JSON.stringify(tabs.value.map(t => t.path))) } catch { /* storage disabled */ }
}
watch(entries, (menus, previous) => {
  if (!menus.length) return
  const allowed = new Set(menus.map(m => m.path).filter(path => path && router.resolve(path).matched.length))
  if (restored) {
    const revoked = new Set(previous.map(m => m.path).filter(path => path && !allowed.has(path)))
    tabs.value = tabs.value.filter(t => t.path === '/' || t.path === route.path || !revoked.has(t.path))
    persist()
    return
  }
  let saved = []
  try { if (storageKey) saved = savedPaths(sessionStorage.getItem(storageKey), allowed) } catch { /* session only */ }
  const opened = new Map(tabs.value.map(tab => [tab.path, tab]))
  // Restore labels only. Each view must pass router guards before it mounts.
  tabs.value = [...new Set(['/', ...saved, ...opened.keys()])].map(path => opened.get(path) || { path })
  restored = true
  persist()
  reveal()
}, { immediate: true })
watch(router.currentRoute, location => {
  if (location.path === '/login' || location.matched.length < 2) return
  popup.value = null
  const tab = { path: location.path, location }
  const list = tabs.value.slice()
  const index = list.findIndex(t => t.path === tab.path)
  if (index < 0) list.push(tab)
  else list[index] = tab
  tabs.value = list
  persist()
  reveal()
}, { immediate: true, flush: 'sync' })

function scrollStrip(event) {
  const bar = strip.value
  if (bar.scrollWidth <= bar.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  event.preventDefault()
  bar.scrollLeft += event.deltaY
}
function openMenu(event, tab) {
  selected.value = tab
  popup.value = { left: Math.max(4, Math.min(event.clientX, window.innerWidth - 158)) + 'px',
    top: Math.max(4, Math.min(event.clientY, window.innerHeight - 200)) + 'px' }
}
function targets(tab, action) {
  return tab ? closeTargets(tabs.value, tab.path, action) : []
}
function handleCommand(action) {
  popup.value = null
  close(selected.value, action)
}
function modified(list) {
  return list.filter(t => panes.get(t.path)?.hasChanges())
}
let closing = false
async function close(tab, action) {
  const removed = targets(tab, action)
  if (!removed.length || closing) return
  closing = true
  try {
    const dirty = modified(removed)
    if (dirty.length) {
      try {
        await ElMessageBox.confirm(`「${dirty.map(title).join('、')}」可能有未保存内容，关闭将丢失这些内容。`,
          '确认关闭标签页', { type: 'warning', confirmButtonText: '仍然关闭', cancelButtonText: '返回编辑' })
      } catch { return }
    }
    const paths = new Set(removed.map(t => t.path))
    if (paths.has(route.path)) {
      const next = neighbor(tabs.value, route.path, removed)
      if (!next || await router.replace(next.location?.fullPath || entries.value.find(m => m.path === next.path)?.target || next.path)) return
    }
    tabs.value = tabs.value.filter(t => t.path === route.path || !paths.has(t.path))
    persist()
    reveal()
  } finally { closing = false }
}
function onUnload(event) {
  if (!modified(tabs.value).length) return
  event.preventDefault()
  event.returnValue = ''
}
function escape(event) { if (event.key === 'Escape' && popup.value) { popup.value = null; event.stopPropagation() } }
onMounted(() => {
  window.addEventListener('beforeunload', onUnload)
  window.addEventListener('keydown', escape, true)
  reveal()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onUnload)
  window.removeEventListener('keydown', escape, true)
})
function clearSession() {
  try { if (storageKey) sessionStorage.removeItem(storageKey) } catch { /* storage disabled */ }
}
defineExpose({ link, clearSession, hasChanges: () => modified(tabs.value).length > 0 })
</script>

<style scoped>
.workspace-bar { display:flex; flex:none; align-items:stretch; min-width:0; height:40px; background:#fff; border-bottom:1px solid var(--erp-border); }
.workspace-strip { display:flex; flex:1; min-width:0; overflow-x:auto; scrollbar-width:thin; scrollbar-color:#c6d5e2 transparent; }
.workspace-strip::-webkit-scrollbar { height:3px; }
.workspace-item { display:flex; flex:none; align-items:center; padding:0 9px 0 14px; border-right:1px solid var(--erp-border-soft); color:var(--erp-text-secondary); }
.workspace-bar button,.workspace-menu button { display:flex; align-items:center; gap:6px; border:0; background:none; color:inherit; font-size:13px; cursor:pointer; white-space:nowrap; }
.workspace-item > [role=tab] { height:100%; padding:0 6px 0 0; }
.workspace-item.current { color:var(--erp-primary); background:var(--erp-primary-soft); box-shadow:inset 0 -2px var(--erp-primary); font-weight:600; }
.workspace-item:hover,.more-tabs:hover,.workspace-menu button:hover:enabled { background:var(--erp-primary-soft); color:var(--erp-primary); }
.remove-tab { padding:3px; border-radius:4px; }
.remove-tab:hover { background:#d5e5f8; }
.workspace-bar .more-tabs { height:100%; padding:0 14px; border-left:1px solid var(--erp-border); }
.menu-mask { position:fixed; inset:0; z-index:3000; }
.workspace-menu { position:fixed; width:150px; padding:5px; background:white; border-radius:6px; border:1px solid var(--erp-border); box-shadow:var(--erp-overlay-shadow); }
.workspace-menu button { width:100%; padding:9px 12px; border-radius:4px; }
.workspace-menu button:disabled { color:#aab5bf; cursor:default; }
</style>
