<template>
  <el-sub-menu v-if="hasChildren" :index="menu.menuCode">
    <template #title>
      <el-icon v-if="menu.icon"><component :is="iconMap[menu.icon]" /></el-icon>
      <span>{{ menu.name }}</span>
    </template>
    <SidebarMenuItem
      v-for="child in menu.children"
      :key="child.menuCode"
      :menu="child"
      :icon-map="iconMap"
    />
  </el-sub-menu>
  <el-menu-item v-else :index="menu.path || menu.menuCode" :route="tabLink(menu.path) || menu.target || menu.path || undefined">
    <el-icon v-if="menu.icon"><component :is="iconMap[menu.icon]" /></el-icon>
    <span>{{ menu.name }}</span>
  </el-menu-item>
</template>

<script setup>
import { computed, inject } from 'vue'
import { tabLinksKey } from '../utils/workspaceTabs.mjs'
const tabLink = inject(tabLinksKey, () => undefined)
defineOptions({ name: 'SidebarMenuItem' })

const props = defineProps({
  menu: { type: Object, required: true },
  iconMap: { type: Object, required: true }
})

const hasChildren = computed(() => Array.isArray(props.menu.children) && props.menu.children.length > 0)
</script>
