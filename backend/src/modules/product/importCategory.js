function resolveImportCategory(value, categories) {
  const path = String(value || '').split('/').map(part => part.trim());
  let parentId = null;
  for (const name of path) {
    const matches = categories.filter(category =>
      name && category.name === name && Number(category.status) === 1 &&
      (category.parent_id || null) === parentId
    );
    if (matches.length !== 1) {
      throw new Error(`商品分类“${value || '空'}”未匹配到启用的分类路径。请核对完整路径；如缺少分类，请先在分类管理中手工添加，再重新上传。`);
    }
    parentId = matches[0].category_id;
  }
  return parentId;
}

module.exports = { resolveImportCategory };
