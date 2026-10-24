export const FPS = 30;
export const TOTAL = 1500;
export const SHOTS = [
  { id: "opening", label: "文字揭幕", from: 0, duration: 180 },
  { id: "context", label: "同一个上下文", from: 180, duration: 180 },
  { id: "reading", label: "读懂网页", from: 360, duration: 300 },
  { id: "writing", label: "写好内容", from: 660, duration: 300 },
  { id: "tasks", label: "推进任务", from: 960, duration: 240 },
  { id: "control", label: "自主掌控", from: 1200, duration: 150 },
  { id: "closing", label: "品牌收束", from: 1350, duration: 150 },
] as const;
export const NARRATION = [
  { id: "01", from: 18, slot: 132, text: "你每天的工作，都在浏览器里。" },
  { id: "02", from: 192, slot: 145, text: "现在，让 AI 也来到这里。" },
  { id: "03", from: 378, slot: 107, text: "打开网页，直接提问。" },
  {
    id: "04",
    from: 495,
    slot: 148,
    text: "重点、截止时间和行动清单，清楚呈现。",
  },
  { id: "05", from: 678, slot: 135, text: "接着，把想法写成一份清晰的通知。" },
  { id: "06", from: 825, slot: 115, text: "继续追问，不用重述背景。" },
  {
    id: "07",
    from: 975,
    slot: 205,
    text: "把页面、资料和结果连在一起，推动任务继续向前。",
  },
  { id: "08", from: 1208, slot: 130, text: "选择你的模型，设定执行范围。" },
  {
    id: "09",
    from: 1360,
    slot: 131,
    text: "Web Assist。你的下一步，就在浏览器里。",
  },
] as const;
