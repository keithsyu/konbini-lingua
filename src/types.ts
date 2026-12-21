export type LangCode = 'jp' | 'en' | 'kr';

export interface WarmupSymbol {
  char: string;
  sound: string;
  /** 独立的音频标识（对应 public/audio/day1/warmup_<lang>_<audioId>.mp3），防止与例词串音 */
  audioId?: string;
  /** 可选：显示与朗读分离，音频生成与播放优先读取此字段（如韩语 ㅁ -> "마, 마"） */
  ttsText?: string;
  /** @deprecated 兼容字段，请优先使用 ttsText */
  speechText?: string;
  mnemonic: string;
  exampleWord: string;
  exampleGloss?: string;
}

export interface WarmupQuiz {
  prompt: string;
  /** 独立热身音频标识（如 "ka" / "ch" / "m"），与对应符号音频严格对齐 */
  audioId?: string;
  /** 可选：题目配套可点击朗读的音频文本 */
  audioText?: string;
  options: string[];
  answer: string;
  feedback: string;
}

export interface WarmupData {
  title?: string;
  subtitle?: string;
  symbols: WarmupSymbol[];
  quiz: WarmupQuiz;
}

export interface WordToken {
  id: string;
  text: string;
  reading: string;
  icon: string;
  gloss: string;
  /** 逐字注音或音节重音：日/韩用 字[音] 渲染 <ruby>，英语用 · 切分并大写重音 */
  reading_guide?: string;
  scene_note?: string;
  insight?: string;
  /** @deprecated 仅用于向后兼容旧关卡数据 */
  zh?: string;
  fog: boolean;
}

export interface SceneHotspot {
  id: string;
  tokenId: string;
  x: number; // 百分比 0-100（基于背景图宽度）
  y: number; // 百分比 0-100（基于背景图高度）
  icon: string;
  text: string;
  reading: string;
  gloss: string;
  reading_guide?: string;
  scene_note?: string;
  insight?: string;
  /** @deprecated 仅用于向后兼容旧关卡数据 */
  zh?: string;
  addToBasket?: boolean;
}

export interface DialogueChoice {
  id: string;
  gesture: string;
  text: string;
  reading: string;
  gloss: string;
  reading_guide?: string;
  scene_note?: string;
  insight?: string;
  /** @deprecated 仅用于向后兼容旧关卡数据 */
  zhHint?: string;
  unlockTokenIds: string[];
  nextNodeId: string;
}

export interface StoryNode {
  id: string;
  stage: number;
  stageIcon: string;
  bg_image: string;
  speaker: string;
  speechText: string;
  scene_note?: string;
  requiredHotspotCount?: number;
  hotspots?: SceneHotspot[];
  tokens: WordToken[];
  choices: DialogueChoice[];
}

export interface LanguagePack {
  code: LangCode;
  label: string;
  shortLabel: string;
  speechLang: string;
  title: string;
  warmup?: WarmupData;
  nodes: StoryNode[];
}

export interface DayMeta {
  day: number;
  titleZh: string;
  icon: string;
  subtitle: string;
  available: boolean;
}

export interface DayScript {
  day: number;
  titleZh?: string;
  version: string;
  /** 可选：物品收集条文案定制（如 Day 1 为“准备入境材料”，Day 6 为“放入购物篮”） */
  collectLabel?: string;
  collectHint?: string;
  languages: Record<LangCode, LanguagePack>;
}

export interface UnlockedWordRecord {
  id: string;
  lang: LangCode;
  text: string;
  reading: string;
  icon: string;
  gloss: string;
  /** @deprecated 仅用于向后兼容旧 localStorage 缓存 */
  zh?: string;
  unlockedAt: number;
}

export interface BasketItem {
  key: string; // 跨语言商品键，如 water / onigiri / bento
  icon: string;
  labelByLang: Record<LangCode, string>;
  gloss: string;
}
