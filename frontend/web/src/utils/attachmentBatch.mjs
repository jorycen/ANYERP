export async function uploadBatch(files, remaining, upload, progress) {
  if (files.length > remaining) throw new Error(`还可上传 ${remaining} 份，本次已选 ${files.length} 份，请重新选择`)
  const uploaded = []
  const failed = []
  for (const [index, file] of files.entries()) {
    progress(index + 1, files.length)
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('超过 10MB')
      const result = await upload(file)
      const data = result?.data || result
      const url = data?.fileId || data?.url
      if (!url || (result.code != null && result.code !== 0)) throw new Error(result?.message || '未返回附件地址')
      uploaded.push({ url, name: file.name, size: file.size })
    } catch (error) {
      failed.push(file.name + '（' + (error.response?.data?.message || error.message || '上传失败') + '）')
    }
  }
  return { uploaded, failed }
}
