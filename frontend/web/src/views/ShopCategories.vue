<template>
  <div class="tree">
    <div v-for="(node, i) in tree" :key="node.id || i" class="branch">
      <div class="line">
        <el-input v-model="node.name" placeholder="一级分类" /><el-switch
          v-model="node.enabled"
          active-text="启用"
        />
        <el-button link :disabled="!i" @click="up(tree, i)">上移</el-button
        ><el-button link type="primary" @click="node.children.push(blank())">＋ 二级分类</el-button
        ><el-button link type="danger" @click="tree.splice(i, 1)">删除</el-button>
      </div>
      <div v-for="(c, j) in node.children" :key="c.id || j" class="line child">
        <el-input v-model="c.name" placeholder="二级分类" /><el-switch
          v-model="c.enabled"
          active-text="启用"
        />
        <el-button link :disabled="!j" @click="up(node.children, j)">上移</el-button>
        <el-button link type="danger" @click="node.children.splice(j, 1)">删除</el-button>
      </div>
    </div>
    <el-button @click="tree.push({ ...blank(), children: [] })">＋ 一级分类</el-button>
  </div>
</template>
<script setup>
defineProps({ tree: Array });
const blank = () => ({ name: '', enabled: true });
function up(list, i) {
  list.splice(i - 1, 0, ...list.splice(i, 1));
}
</script>
<style scoped>
.tree {
  width: 100%;
}
.branch {
  border: 1px solid #dfe6ef;
  border-radius: 10px;
  margin-bottom: 12px;
  padding: 10px 16px;
}
.line {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.line .el-input {
  max-width: 210px;
}
.child {
  margin: 10px 0 0 24px;
  border-left: 2px solid #d9e8ff;
  padding-left: 12px;
}
</style>
