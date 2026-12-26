// 预览里不弹文件选择框：点「导入」直接当作用户取消了。
export async function getDocumentAsync() {
  return { canceled: true, assets: [] };
}
