/**
 * bubbleBridge —— 装饰气泡(BubbleField) 与 对话气泡(ChatBubble) 之间的物理桥。
 * BubbleField 挂载时注册 applyPush；ChatBubble 拖动时调用，
 * 让被拖的大气泡能把路上的装饰气泡撞开。
 * 坐标统一用 clientX/clientY（视口坐标），由 BubbleField 内部换算成舞台坐标。
 */
const bridge = { applyPush: null }
export default bridge
