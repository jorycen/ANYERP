import { h, inject } from 'vue'
import { ElDialog, ElDrawer } from 'element-plus'
import { tabHostKey } from '../utils/workspaceTabs.mjs'

// Keep nested dialogs (including append-to-body) inside their own workspace.
// Login, password changes and global confirmation boxes stay outside the panes.
export function installWorkspaceOverlays(app) {
  for (const [tag, component] of [['el-dialog', ElDialog], ['el-drawer', ElDrawer]]) {
    app.component(tag, {
      inheritAttrs: false,
      setup(_, { attrs, slots }) {
        const pane = inject(tabHostKey, null)
        return () => h(component, pane ? {
          ...attrs,
          appendTo: pane.host.value,
          appendToBody: true,
          lockScroll: false,
          ...(!pane.active.value ? { closeOnPressEscape: false } : {})
        } : attrs, slots)
      }
    })
  }
}
