// 猫在屏幕上的实时包围盒（舞台坐标系，px）
// JellySea 的渲染循环节流写入；ChatPanel 读取它来限定用户气泡的最大直径，
// 保证气泡再大也不会钻到猫身下被遮住。
export default {
  left: Infinity,   // 猫贴图左缘的屏幕 x
  right: -Infinity, // 右缘
  w: 0,             // 舞台宽度
}
