import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Languages,
  Lightbulb,
  Lock,
  RotateCcw,
  ShoppingBasket,
  SkipForward,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  BasketItem,
  DayMeta,
  DayScript,
  DialogueChoice,
  LangCode,
  SceneHotspot,
  UnlockedWordRecord,
  WordToken,
} from './types';
import {
  playChoiceClick,
  playPickupPop,
  playUnlockChime,
  playWarmupAudio,
  preloadAudioManifest,
  preloadWarmupAudio,
  setActiveAudioDay,
  setMissingVoiceHandler,
  speakText,
  stopSpeech,
  withBase,
} from './utils/sound';

const STORAGE_KEY = 'konbini_lingua_vocab_v1';
const LANG_ORDER: LangCode[] = ['jp', 'en', 'kr'];

/** 统一读取精准词义 gloss，并向后兼容旧字段 zh / zhHint */
function resolveGloss(
  item: { gloss?: string; zh?: string; zhHint?: string } | null | undefined
): string {
  if (!item) return '';
  return item.gloss ?? item.zh ?? item.zhHint ?? '';
}

/**
 * 原生 <ruby> 辅助注音渲染：
 * - 日/韩：解析 `字[音]` 语法，在每个目标字符正上方渲染 <ruby>，不破坏原词完整性
 * - 英语：将音节切分与重音（如 con·VE·nience）渲染在单词正上方
 */
function RubyText({
  text,
  readingGuide,
  enabled,
}: {
  text: string;
  readingGuide?: string;
  enabled: boolean;
}) {
  if (!enabled || !readingGuide) {
    return <>{text}</>;
  }

  // 日/韩逐字注音格式：包含 `字[音]`
  if (readingGuide.includes('[')) {
    const regex = /([一-龯々가-힣A-Za-z0-9]+)\[([^\]]+)\]/g;
    const parts: ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null = regex.exec(readingGuide);
    let keyIdx = 0;

    while (match !== null) {
      if (match.index > lastIndex) {
        parts.push(
          <span key={`t_${keyIdx++}`}>{readingGuide.slice(lastIndex, match.index)}</span>
        );
      }
      parts.push(
        <ruby key={`r_${keyIdx++}`} className="lingua-ruby">
          {match[1]}
          <rt>{match[2]}</rt>
        </ruby>
      );
      lastIndex = regex.lastIndex;
      match = regex.exec(readingGuide);
    }

    if (lastIndex < readingGuide.length) {
      parts.push(<span key={`t_${keyIdx++}`}>{readingGuide.slice(lastIndex)}</span>);
    }

    return <span className="lingua-ruby-text">{parts}</span>;
  }

  // 英语音节与重音格式（如 con·VE·nience STORE）：保持原词完整，在正上方以 <ruby> 提示
  return (
    <span className="lingua-ruby-text">
      <ruby className="lingua-ruby-en">
        {text}
        <rt>{readingGuide}</rt>
      </ruby>
    </span>
  );
}

function loadVocabStore(): Record<string, UnlockedWordRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<UnlockedWordRecord>>;
    const normalized: Record<string, UnlockedWordRecord> = {};
    for (const [key, item] of Object.entries(parsed)) {
      if (!item || !item.id || !item.lang || !item.text) continue;
      normalized[key] = {
        id: item.id,
        lang: item.lang,
        text: item.text,
        reading: item.reading ?? '',
        icon: item.icon ?? '✨',
        gloss: resolveGloss(item),
        unlockedAt: item.unlockedAt ?? Date.now(),
      };
    }
    return normalized;
  } catch {
    return {};
  }
}

export default function App() {
  const [daysList, setDaysList] = useState<DayMeta[]>([]);
  const [activeDay, setActiveDay] = useState<number>(() => {
    if (typeof window === 'undefined') return 1;
    const raw = new URLSearchParams(window.location.search).get('day');
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
  });
  const [dayMenuOpen, setDayMenuOpen] = useState(false);
  const [script, setScript] = useState<DayScript | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lang, setLang] = useState<LangCode>('jp');
  const [currentNodeId, setCurrentNodeId] = useState<string>('');
  const [nodeHistory, setNodeHistory] = useState<string[]>([]);
  const [vocabMap, setVocabMap] = useState<Record<string, UnlockedWordRecord>>(() =>
    loadVocabStore()
  );
  const [basketKeys, setBasketKeys] = useState<string[]>([]);
  const [activeToken, setActiveToken] = useState<WordToken | null>(null);
  const [activeHotspotId, setActiveHotspotId] = useState<string | null>(null);
  const [hotspotInsightOpen, setHotspotInsightOpen] = useState(false);
  const [expandedChoiceId, setExpandedChoiceId] = useState<string | null>(null);
  const [hotspotAlert, setHotspotAlert] = useState(false);
  const [justRevealedIds, setJustRevealedIds] = useState<Record<string, boolean>>({});
  const [vocabOpen, setVocabOpen] = useState(false);
  const [cleanView, setCleanView] = useState(false);
  const [showReadingGuide, setShowReadingGuide] = useState(true);
  const [warmupDismissedMap, setWarmupDismissedMap] = useState<Record<string, boolean>>({});
  const [warmupQuizChoice, setWarmupQuizChoice] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [voiceWarning, setVoiceWarning] = useState<string | null>(null);

  const transitionTimerRef = useRef<number | null>(null);
  const speakFallbackTimerRef = useRef<number | null>(null);
  const alertTimerRef = useRef<number | null>(null);
  const voiceWarningTimerRef = useRef<number | null>(null);

  const clearTransitionTimer = () => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  };

  // 加载关卡目录（Day 1 ~ Day 6）
  useEffect(() => {
    fetch(withBase('data/days.json'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { days?: DayMeta[] } | null) => {
        if (data?.days) {
          setDaysList(data.days);
        }
      })
      .catch(() => {});
  }, []);

  // 按当前选中关卡加载离线 JSON 剧本并预加载对应关卡的本地 MP3 清单
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setScript(null);
    setActiveAudioDay(activeDay);
    preloadAudioManifest(activeDay);

    fetch(withBase(`data/day${activeDay}.json`))
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: DayScript) => {
        if (cancelled) return;
        setScript(data);
        const firstNodeId = data.languages[lang]?.nodes[0]?.id ?? data.languages.jp?.nodes[0]?.id ?? '';
        setCurrentNodeId(firstNodeId);
        setNodeHistory([]);
        setBasketKeys([]);
        setActiveToken(null);
        setActiveHotspotId(null);
        setExpandedChoiceId(null);
        setHotspotAlert(false);
        setWarmupQuizChoice(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : '加载剧本失败');
      });

    return () => {
      cancelled = true;
    };
  }, [activeDay]);

  // 持久化个人词库账本到 localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(vocabMap));
    } catch {
      // 忽略隐私模式写入失败
    }
  }, [vocabMap]);

  // 注册缺失语音包提示回调 & 预加载语音列表（部分浏览器首次异步返回）
  useEffect(() => {
    const langDisplayMap: Record<string, string> = {
      ko: '韩语',
      ja: '日语',
      en: '英语',
    };

    setMissingVoiceHandler(({ normalizedLang }) => {
      const prefix = normalizedLang.split('-')[0].toLowerCase();
      const langName = langDisplayMap[prefix] ?? normalizedLang;
      setVoiceWarning(
        `当前浏览器未检测到${langName}语音包，建议使用 Edge 浏览器或安装系统${langName}语音`
      );
      if (voiceWarningTimerRef.current !== null) {
        window.clearTimeout(voiceWarningTimerRef.current);
      }
      voiceWarningTimerRef.current = window.setTimeout(() => {
        setVoiceWarning(null);
        voiceWarningTimerRef.current = null;
      }, 6500);
    });

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return () => {
        setMissingVoiceHandler(null);
      };
    }

    const synth = window.speechSynthesis;
    const warmVoices = () => {
      synth.getVoices();
    };
    warmVoices();
    synth.addEventListener?.('voiceschanged', warmVoices);
    return () => {
      setMissingVoiceHandler(null);
      synth.removeEventListener?.('voiceschanged', warmVoices);
      clearTransitionTimer();
      if (speakFallbackTimerRef.current !== null) {
        window.clearTimeout(speakFallbackTimerRef.current);
      }
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
      }
      if (voiceWarningTimerRef.current !== null) {
        window.clearTimeout(voiceWarningTimerRef.current);
      }
      stopSpeech();
    };
  }, []);

  const langPack = script?.languages[lang] ?? null;

  const isCompleted = currentNodeId === 'COMPLETED';
  const currentNode = useMemo(() => {
    if (!langPack) return null;
    if (isCompleted) return langPack.nodes[langPack.nodes.length - 1];
    return langPack.nodes.find((n) => n.id === currentNodeId) ?? langPack.nodes[0];
  }, [langPack, currentNodeId, isCompleted]);

  // 跨语言商品目录（用于购物篮在日/英/韩之间同步显示）
  const basketCatalog = useMemo(() => {
    const map: Record<string, BasketItem> = {};
    if (!script) return map;

    for (const code of LANG_ORDER) {
      const pack = script.languages[code];
      if (!pack) continue;
      for (const node of pack.nodes) {
        for (const spot of node.hotspots ?? []) {
          if (!spot.addToBasket) continue;
          if (!map[spot.id]) {
            map[spot.id] = {
              key: spot.id,
              icon: spot.icon,
              labelByLang: {
                jp: spot.text,
                en: spot.text,
                kr: spot.text,
              },
              gloss: resolveGloss(spot),
            };
          }
          map[spot.id].labelByLang[code] = spot.text;
        }
      }
    }
    return map;
  }, [script]);

  // 统计当前语言的所有可解锁词（包含台词迷雾词 + 场景实物热点词，按 id 去重）
  const currentLangCollectibleTokens = useMemo(() => {
    if (!langPack) return [];
    const seen = new Set<string>();
    const list: WordToken[] = [];
    for (const node of langPack.nodes) {
      for (const t of node.tokens) {
        if (t.fog && !seen.has(t.id)) {
          seen.add(t.id);
          list.push(t);
        }
      }
      for (const spot of node.hotspots ?? []) {
        if (!seen.has(spot.tokenId)) {
          seen.add(spot.tokenId);
          list.push({
            id: spot.tokenId,
            text: spot.text,
            reading: spot.reading,
            reading_guide: spot.reading_guide,
            icon: spot.icon,
            gloss: resolveGloss(spot),
            scene_note: spot.scene_note,
            insight: spot.insight,
            fog: true,
          });
        }
      }
    }
    return list;
  }, [langPack]);

  const unlockedForCurrentLang = useMemo(() => {
    return Object.values(vocabMap)
      .filter((item) => item.lang === lang)
      .sort((a, b) => b.unlockedAt - a.unlockedAt);
  }, [vocabMap, lang]);

  // 点亮指定词条（可单个或批量），返回本次是否新解锁了至少一个词
  const unlockTokens = (tokens: WordToken[]): boolean => {
    const newlyUnlocked = tokens.filter((t) => t.fog && !vocabMap[t.id]);
    if (newlyUnlocked.length === 0) return false;

    const now = Date.now();
    setVocabMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const token of newlyUnlocked) {
        if (!next[token.id]) {
          next[token.id] = {
            id: token.id,
            lang,
            text: token.text,
            reading: token.reading,
            icon: token.icon,
            gloss: resolveGloss(token),
            unlockedAt: now,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    playUnlockChime();
    const flashPatch: Record<string, boolean> = {};
    newlyUnlocked.forEach((t) => {
      flashPatch[t.id] = true;
    });
    setJustRevealedIds((prev) => ({ ...prev, ...flashPatch }));
    window.setTimeout(() => {
      setJustRevealedIds((prev) => {
        const copy = { ...prev };
        newlyUnlocked.forEach((t) => delete copy[t.id]);
        return copy;
      });
    }, 650);

    return true;
  };

  // 点击台词中的词条（发声 + 若为迷雾词则点亮）
  const handleTokenClick = (token: WordToken) => {
    if (!langPack) return;
    const unlockedNow = unlockTokens([token]);
    if (!unlockedNow) {
      playChoiceClick();
    }
    setActiveToken(token);
    setActiveHotspotId(null);
    setHotspotInsightOpen(false);
    speakText(token.text, langPack.speechLang, 0.88);
  };

  // 点击选项旁的灯泡图标：在当前选项正下方就近展开/收起规律拆解（不跳转下一幕）
  const handleToggleChoiceInsight = (choice: DialogueChoice) => {
    if (!langPack) return;
    playChoiceClick();
    setExpandedChoiceId((prev) => (prev === choice.id ? null : choice.id));
  };

  // 点击背景中的实物热点（发声 + 点亮对应词汇 + 货架商品加入购物篮）
  const handleHotspotClick = (hotspot: SceneHotspot) => {
    if (!langPack) return;

    const hotspotToken: WordToken = {
      id: hotspot.tokenId,
      text: hotspot.text,
      reading: hotspot.reading,
      reading_guide: hotspot.reading_guide,
      icon: hotspot.icon,
      gloss: resolveGloss(hotspot),
      scene_note: hotspot.scene_note,
      insight: hotspot.insight,
      fog: true,
    };

    const unlockedNow = unlockTokens([hotspotToken]);

    let addedNewItem = false;
    if (hotspot.addToBasket && !basketKeys.includes(hotspot.id)) {
      addedNewItem = true;
      setBasketKeys((prev) => (prev.includes(hotspot.id) ? prev : [...prev, hotspot.id]));
      setHotspotAlert(false);
    }

    if (!unlockedNow) {
      if (addedNewItem) {
        playPickupPop();
      } else {
        playChoiceClick();
      }
    }

    setHotspotInsightOpen((prev) => (activeHotspotId === hotspot.id ? prev : false));
    setActiveHotspotId(hotspot.id);
    setActiveToken(hotspotToken);
    speakText(hotspot.text, langPack.speechLang, 0.88);
  };

  // 从购物篮移除某件商品
  const handleRemoveBasketItem = (itemKey: string) => {
    playChoiceClick();
    setBasketKeys((prev) => prev.filter((k) => k !== itemKey));
  };

  // 点击购物篮中的商品胶囊发声
  const handleSpeakBasketItem = (itemKey: string) => {
    if (!langPack) return;
    const item = basketCatalog[itemKey];
    if (!item) return;
    playChoiceClick();
    speakText(item.labelByLang[lang], langPack.speechLang, 0.88);
  };

  // 朗读整句台词（同时退回整句意思视图）
  const handleSpeakLine = () => {
    if (!langPack || !currentNode) return;
    setActiveToken(null);
    setActiveHotspotId(null);
    if (speakFallbackTimerRef.current !== null) {
      window.clearTimeout(speakFallbackTimerRef.current);
    }
    setSpeaking(true);
    speakText(currentNode.speechText, langPack.speechLang, 0.9, () => {
      setSpeaking(false);
      if (speakFallbackTimerRef.current !== null) {
        window.clearTimeout(speakFallbackTimerRef.current);
        speakFallbackTimerRef.current = null;
      }
    });
    speakFallbackTimerRef.current = window.setTimeout(() => {
      setSpeaking(false);
      speakFallbackTimerRef.current = null;
    }, 4500);
  };

  // 货架场景是否满足最少拿取件数要求
  const requiredBasketCount = currentNode?.requiredHotspotCount ?? 0;
  const isChoiceLockedByHotspots =
    !isCompleted && requiredBasketCount > 0 && basketKeys.length < requiredBasketCount;

  // 选择手势选项
  const handleSelectChoice = (choiceId: string) => {
    if (!currentNode || !langPack) return;

    if (isChoiceLockedByHotspots) {
      playChoiceClick();
      setHotspotAlert(true);
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
      }
      alertTimerRef.current = window.setTimeout(() => {
        setHotspotAlert(false);
        alertTimerRef.current = null;
      }, 1800);
      return;
    }

    const choice = currentNode.choices.find((c) => c.id === choiceId);
    if (!choice) return;

    const toUnlock = currentNode.tokens.filter((t) => choice.unlockTokenIds.includes(t.id));
    const hadNewUnlock = unlockTokens(toUnlock);

    if (!hadNewUnlock) {
      playChoiceClick();
    }

    // 朗读玩家选择的回应短句
    speakText(choice.text, langPack.speechLang, 0.95);

    setActiveToken(null);
    setActiveHotspotId(null);
    setExpandedChoiceId(null);
    setHotspotAlert(false);

    const fromNodeId = currentNode.id;
    const nextNodeId = choice.nextNodeId;

    clearTransitionTimer();
    transitionTimerRef.current = window.setTimeout(() => {
      setNodeHistory((prev) => [...prev, fromNodeId]);
      setCurrentNodeId(nextNodeId);
      transitionTimerRef.current = null;
    }, hadNewUnlock ? 260 : 120);
  };

  // 返回上一幕
  const canGoBack = nodeHistory.length > 0;
  const handleGoBack = () => {
    if (nodeHistory.length === 0) return;
    clearTransitionTimer();
    stopSpeech();
    setSpeaking(false);
    playChoiceClick();

    const prevNodeId = nodeHistory[nodeHistory.length - 1];
    setNodeHistory((prev) => prev.slice(0, -1));
    setCurrentNodeId(prevNodeId);
    setActiveToken(null);
    setActiveHotspotId(null);
    setExpandedChoiceId(null);
    setHotspotAlert(false);
  };

  // 切换语言（保留当前节点、历史与购物篮）
  const handleSwitchLang = (nextLang: LangCode) => {
    if (nextLang === lang) return;
    clearTransitionTimer();
    stopSpeech();
    setSpeaking(false);
    setVoiceWarning(null);
    setWarmupQuizChoice(null);
    playChoiceClick();
    setLang(nextLang);
    setActiveToken(null);
    setActiveHotspotId(null);
    setExpandedChoiceId(null);
  };

  const handleCompleteWarmup = () => {
    playChoiceClick();
    stopSpeech();
    setWarmupDismissedMap((prev) => ({ ...prev, [`${activeDay}:${lang}`]: true }));
    setWarmupQuizChoice(null);
  };

  const handleSelectDay = (nextDay: number) => {
    setDayMenuOpen(false);
    if (nextDay === activeDay) return;
    clearTransitionTimer();
    stopSpeech();
    setSpeaking(false);
    setVoiceWarning(null);
    playChoiceClick();
    setActiveDay(nextDay);
  };

  // 优先查 manifest._warmup 一步直连对应音频（0 次 404：日语真人音、英语 s/t 真人音、韩语与英语 ch/ee 直连 edge-tts 清晰版）
  const handlePlayWarmupAudio = (audioId: string | undefined, fallbackText: string) => {
    if (!langPack) return;
    if (audioId) {
      playWarmupAudio(langPack.code, audioId, fallbackText, langPack.speechLang, 0.85);
      return;
    }
    speakText(fallbackText, langPack.speechLang, 0.85);
  };

  const handleWarmupQuizSelect = (option: string) => {
    if (!langPack?.warmup) return;
    setWarmupQuizChoice(option);
    if (option === langPack.warmup.quiz.answer) {
      playUnlockChime();
      const quiz = langPack.warmup.quiz;
      if (quiz.audioId || quiz.audioText) {
        handlePlayWarmupAudio(quiz.audioId, quiz.audioText ?? quiz.answer);
      }
    } else {
      playChoiceClick();
    }
  };

  const handleRestart = () => {
    clearTransitionTimer();
    stopSpeech();
    setSpeaking(false);
    playChoiceClick();
    const firstNodeId = langPack?.nodes[0]?.id ?? '';
    setCurrentNodeId(firstNodeId);
    setNodeHistory([]);
    setBasketKeys([]);
    setActiveToken(null);
    setActiveHotspotId(null);
    setExpandedChoiceId(null);
    setHotspotAlert(false);
  };

  const handleClearCurrentLangVocab = () => {
    playChoiceClick();
    setVocabMap((prev) => {
      const next: Record<string, UnlockedWordRecord> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.lang !== lang) next[k] = v;
      }
      return next;
    });
  };

  const firstNodeIdOfPack = langPack?.nodes[0]?.id ?? '';
  const warmupKey = `${activeDay}:${lang}`;
  const showWarmup =
    Boolean(langPack?.warmup) &&
    !warmupDismissedMap[warmupKey] &&
    currentNodeId === firstNodeIdOfPack &&
    nodeHistory.length === 0;

  // 进入微热身或切换语言时，提前预加载当前语言的 4 个热身 MP3，手机点击秒出声
  useEffect(() => {
    if (!showWarmup || !langPack?.warmup) return;
    const ids = langPack.warmup.symbols
      .map((s) => s.audioId)
      .filter((id): id is string => Boolean(id));
    preloadWarmupAudio(langPack.code, ids);
  }, [showWarmup, langPack]);

  if (loadError) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0d1021] p-6 text-slate-200">
        <div className="max-w-sm rounded-2xl border border-rose-500/30 bg-slate-900/90 p-6 text-center">
          <p className="text-lg font-semibold text-rose-300">剧本加载失败</p>
          <p className="mt-2 text-sm text-slate-400">{loadError}</p>
        </div>
      </div>
    );
  }

  if (!script || !langPack || !currentNode) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0d1021] text-slate-300">
        <div className="flex items-center gap-3 text-sm tracking-widest uppercase">
          <span className="h-2.5 w-2.5 animate-ping rounded-full bg-amber-400" />
          Loading Day 1...
        </div>
      </div>
    );
  }

  const totalFogCount = currentLangCollectibleTokens.length;
  const unlockedCount = unlockedForCurrentLang.length;
  const progressPercent =
    totalFogCount > 0 ? Math.min(100, Math.round((unlockedCount / totalFogCount) * 100)) : 0;

  const sceneHotspots = !cleanView && !isCompleted && !showWarmup ? currentNode.hotspots ?? [] : [];
  const activeSceneNote = currentNode.scene_note?.trim() || '';
  const hasUnrevealedSentenceFog = currentNode.tokens.some(
    (t) => t.fog && !vocabMap[t.id]
  );
  const fullSentenceGloss = currentNode.tokens
    .map((t) => {
      const g = resolveGloss(t).trim();
      if (!g) return '';
      if (/^[（(].*[）)]$/.test(g)) return '';
      if (t.fog && !vocabMap[t.id]) return ' ___ ';
      return g.replace(/[（(](主语|宾语)[）)]/g, '');
    })
    .filter(Boolean)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  const currentDayMeta = daysList.find((d) => d.day === script.day);
  const zhDayTitle = `DAY ${script.day} · ${script.titleZh ?? currentDayMeta?.titleZh ?? '旅行关卡'}`;
  const maxStage = langPack.nodes.reduce((acc, n) => Math.max(acc, n.stage), 1);
  const stageList = Array.from({ length: maxStage }, (_, i) => i + 1);
  const collectLabel = script.collectLabel ?? '点画面里的货架商品放入购物篮';
  const collectHint =
    script.collectHint ?? '点上方画面里的必备物品，听发音并加入清单';
  const collectDoneBadge = script.day === 6 ? '已入篮 ✓' : '已备齐 ✓';
  const collectAddBadge = script.day === 6 ? '+ 放入篮' : '+ 备齐';

  return (
    <div
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#0b0e1e] text-slate-100 select-none"
      onClick={() => setActiveHotspotId(null)}
    >
      {/* 极简单行顶栏（固定高度 48px / h-12，手机绝不折成两排） */}
      <header className="relative z-30 flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-white/10 bg-[#0d1124]/95 px-2.5 backdrop-blur-md sm:h-14 sm:px-5">
        {/* 左侧：返回上一幕 + 中文关卡标题 + 桌面进度点 */}
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2.5">
          {canGoBack && !showWarmup && (
            <button
              type="button"
              onClick={handleGoBack}
              title="返回上一幕"
              aria-label="返回上一幕"
              className="cursor-pointer flex h-8 shrink-0 items-center justify-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2 text-xs font-semibold text-slate-100 transition hover:border-amber-300/50 hover:text-amber-200 active:scale-95 sm:h-9 sm:px-3 sm:text-sm"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden md:inline">上一幕</span>
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              playChoiceClick();
              setDayMenuOpen((open) => !open);
            }}
            title="切换关卡（Day 1 ~ Day 6）"
            className="cursor-pointer flex min-w-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 transition hover:border-amber-300/45 hover:bg-white/[0.08] sm:gap-2 sm:px-3"
          >
            <span className="shrink-0 text-base leading-none sm:text-lg" aria-hidden="true">
              {currentDayMeta?.icon ?? currentNode.stageIcon}
            </span>
            <span className="truncate text-xs font-bold tracking-wide text-amber-200 sm:text-sm">
              {zhDayTitle}
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 text-amber-300/80 transition-transform ${
                dayMenuOpen ? 'rotate-180' : ''
              }`}
            />
            {!showWarmup && (
              <div className="hidden items-center gap-1 lg:flex" aria-label="场景进度">
                {stageList.map((s) => (
                  <span
                    key={s}
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      s === currentNode.stage && !isCompleted
                        ? 'w-5 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]'
                        : s < currentNode.stage || isCompleted
                        ? 'w-2 bg-orange-400/90'
                        : 'w-2 bg-white/25'
                    }`}
                  />
                ))}
              </div>
            )}
          </button>
        </div>

        {/* 右侧：紧凑单行工具组（三语切换 + 注音开关 + 词库 + 桌面纯享） */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {/* 三语一键切换 */}
          <div className="flex h-8 items-center rounded-full border border-white/15 bg-white/[0.05] p-0.5 sm:h-9">
            {LANG_ORDER.map((code) => {
              const active = lang === code;
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => handleSwitchLang(code)}
                  className={`cursor-pointer rounded-full px-2 py-0.5 text-xs font-bold transition-all sm:px-3 sm:py-1 sm:text-sm ${
                    active
                      ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-slate-950 shadow-[0_0_10px_rgba(251,146,60,0.4)]'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {script.languages[code].shortLabel}
                </button>
              );
            })}
          </div>

          {/* 全局辅助注音开关 */}
          <button
            type="button"
            onClick={() => {
              playChoiceClick();
              setShowReadingGuide((v) => !v);
            }}
            title={showReadingGuide ? '关闭辅助注音' : '开启辅助注音'}
            aria-label={showReadingGuide ? '关闭辅助注音' : '开启辅助注音'}
            className={`cursor-pointer flex h-8 items-center gap-1 rounded-full border px-2 text-xs font-semibold transition sm:h-9 sm:px-3 sm:text-sm ${
              showReadingGuide
                ? 'border-amber-300/55 bg-amber-400/20 text-amber-200'
                : 'border-white/15 bg-white/[0.05] text-slate-300 hover:text-white'
            }`}
          >
            <Languages className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            <span className="hidden sm:inline">注音</span>
          </button>

          {/* 已点亮词库按钮 */}
          <button
            type="button"
            onClick={() => setVocabOpen(true)}
            title="打开已点亮词库"
            className="cursor-pointer flex h-8 items-center gap-1 rounded-full border border-amber-300/35 bg-white/[0.05] px-2 text-xs font-semibold text-amber-200 transition hover:border-amber-300/60 hover:bg-white/10 sm:h-9 sm:px-3 sm:text-sm"
          >
            <BookOpen className="h-3.5 w-3.5 text-amber-400 sm:h-4 sm:w-4" />
            <span className="hidden md:inline">词库</span>
            <span className="rounded-full bg-amber-400/20 px-1.5 py-0.5 text-[11px] font-bold text-amber-300 sm:text-xs">
              {unlockedCount}/{totalFogCount}
            </span>
          </button>

          {/* 桌面端纯享画面开关 */}
          {!showWarmup && (
            <button
              type="button"
              onClick={() => setCleanView((v) => !v)}
              title={cleanView ? '显示右侧学习面板' : '隐藏学习面板纯享画面'}
              className="hidden h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-white/[0.05] text-slate-200 transition hover:text-white md:flex"
            >
              {cleanView ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            </button>
          )}
        </div>
      </header>

      {/* 语音包缺失提示条（非阻塞浮动 Toast） */}
      {voiceWarning && (
        <div
          role="status"
          onClick={(e) => e.stopPropagation()}
          className="fixed top-14 left-1/2 z-50 flex w-[calc(100%-24px)] max-w-lg -translate-x-1/2 items-center justify-between gap-2.5 rounded-2xl border border-amber-400/45 bg-[#141933]/95 px-4 py-2.5 text-xs text-amber-100 shadow-[0_12px_36px_rgba(0,0,0,0.65)] backdrop-blur-xl sm:top-16"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>{voiceWarning}</span>
          </div>
          <button
            type="button"
            onClick={() => setVoiceWarning(null)}
            className="cursor-pointer shrink-0 rounded-full p-1 text-amber-200/70 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭语音提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 主体内容区：微热身 或 正关（手机上下分屏 / 电脑左右分栏） */}
      {showWarmup && langPack.warmup ? (
        <main className="relative flex-1 overflow-y-auto">
          {/* 氛围底图与暗色遮罩 */}
          <img
            src={withBase(currentNode.bg_image)}
            alt={zhDayTitle}
            className="pointer-events-none fixed inset-0 h-full w-full object-cover object-bottom opacity-30"
          />
          <div className="pointer-events-none fixed inset-0 bg-gradient-to-b from-[#0b0e1e]/80 via-[#0b0e1e]/88 to-[#0b0e1e]/95" />

          <div className="relative z-10 mx-auto flex min-h-full w-full max-w-3xl flex-col justify-start px-4 py-5 sm:px-6 sm:py-8 md:justify-center">
            <section
              onClick={(e) => e.stopPropagation()}
              className="w-full md:rounded-3xl md:border md:border-amber-300/25 md:bg-[#10142a]/88 md:p-6 md:shadow-[0_24px_70px_rgba(0,0,0,0.65)] md:backdrop-blur-xl"
            >
              {/* 头部标题 + 右上角醒目跳过热身按钮 */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4 md:border-b-0 md:pb-0">
                <div>
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-2.5 py-0.5 text-[11px] font-bold tracking-wider text-amber-300 uppercase">
                    <Sparkles className="h-3 w-3" />
                    WARM-UP · {langPack.label}
                  </div>
                  <h2 className="mt-1.5 text-lg font-bold text-white sm:text-xl">
                    {langPack.warmup.title ?? '关卡前微热身'}
                  </h2>
                  {langPack.warmup.subtitle && (
                    <p className="mt-1 text-sm text-slate-300/90">{langPack.warmup.subtitle}</p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleCompleteWarmup}
                  className="cursor-pointer inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-amber-300/60 hover:bg-amber-400/20 hover:text-amber-200 active:scale-95 sm:text-sm"
                >
                  <SkipForward className="h-4 w-4" />
                  我有基础，跳过热身
                </button>
              </div>

              {/* 手机端严格单列纵向排布（grid-cols-1），电脑端双列（md:grid-cols-2） */}
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                {langPack.warmup.symbols.map((sym) => (
                  <div
                    key={sym.char}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      handlePlayWarmupAudio(
                        sym.audioId,
                        sym.ttsText ?? sym.speechText ?? sym.char
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handlePlayWarmupAudio(
                          sym.audioId,
                          sym.ttsText ?? sym.speechText ?? sym.char
                        );
                      }
                    }}
                    title="点击卡片任意位置听符号发音"
                    className="group cursor-pointer flex flex-col justify-between rounded-2xl border border-white/10 bg-[#121730]/85 p-4 text-left transition hover:border-amber-300/45 hover:bg-[#161d3b] active:scale-[0.99]"
                  >
                    <div className="flex w-full items-start gap-3.5">
                      <span className="flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl border border-amber-300/35 bg-amber-400/15 text-2xl font-extrabold text-amber-200 transition group-hover:scale-105 group-hover:bg-amber-400/25">
                        {sym.char}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-xs font-bold text-amber-200">
                            {sym.sound}
                          </span>
                          <Volume2 className="h-4 w-4 text-amber-300/85" />
                        </div>
                        <p className="mt-1.5 text-[15px] leading-relaxed text-slate-200">
                          {sym.mnemonic}
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 text-xs">
                      <span className="text-slate-400">本关例词</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          speakText(sym.exampleWord, langPack.speechLang, 0.88);
                        }}
                        className="cursor-pointer inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-white/[0.08] px-3 py-1 font-semibold text-slate-100 transition hover:bg-amber-400/20 hover:text-amber-200"
                      >
                        <span>{sym.exampleWord}</span>
                        {sym.exampleGloss && (
                          <span className="text-slate-400">· {sym.exampleGloss}</span>
                        )}
                        <Volume2 className="h-3.5 w-3.5 text-amber-300/85" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* 5 秒极简辨认小测验 */}
              <div className="mt-4 rounded-2xl border border-white/12 bg-[#121730]/80 p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-amber-200">
                    ⚡ 5 秒小测验：{langPack.warmup.quiz.prompt}
                  </p>
                  {(langPack.warmup.quiz.audioId || langPack.warmup.quiz.audioText) && (
                    <button
                      type="button"
                      onClick={() =>
                        handlePlayWarmupAudio(
                          langPack.warmup!.quiz.audioId,
                          langPack.warmup!.quiz.audioText ?? langPack.warmup!.quiz.answer
                        )
                      }
                      className="cursor-pointer inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-amber-300/35 bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-400/25"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      听发音
                    </button>
                  )}
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2.5">
                  {langPack.warmup.quiz.options.map((opt) => {
                    const isSelected = warmupQuizChoice === opt;
                    const isCorrect = opt === langPack.warmup!.quiz.answer;
                    const showRight = isSelected && isCorrect;
                    const showWrong = isSelected && !isCorrect;

                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => handleWarmupQuizSelect(opt)}
                        className={`cursor-pointer rounded-xl border py-3 text-xl font-extrabold transition active:scale-95 ${
                          showRight
                            ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.35)]'
                            : showWrong
                            ? 'border-rose-400/70 bg-rose-500/20 text-rose-200'
                            : 'border-white/15 bg-[#0d1228] text-white hover:border-amber-300/50 hover:bg-amber-400/10'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>

                {warmupQuizChoice && (
                  <div className="mt-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <p
                      className={`text-sm leading-relaxed ${
                        warmupQuizChoice === langPack.warmup.quiz.answer
                          ? 'text-emerald-300'
                          : 'text-rose-300'
                      }`}
                    >
                      {warmupQuizChoice === langPack.warmup.quiz.answer
                        ? `✓ ${langPack.warmup.quiz.feedback}`
                        : '再想想，点上面的符号卡片复习一下就能秒选！'}
                    </p>

                    {warmupQuizChoice === langPack.warmup.quiz.answer && (
                      <button
                        type="button"
                        onClick={handleCompleteWarmup}
                        className="cursor-pointer inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-5 py-2.5 text-sm font-bold text-slate-950 shadow-lg transition hover:brightness-110"
                      >
                        开始 {zhDayTitle}
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </section>
          </div>
        </main>
      ) : (
        /* 正关主结构：手机严格上中下三段式 Flex（零重叠）；电脑左右分栏 */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
          {/* 第二段（手机严格 16:9 完整无裁剪、无任何叠加遮挡）/ 左侧大场景画布（电脑 flex-1 全高） */}
          <div className="relative aspect-video w-full shrink-0 overflow-hidden bg-[#0a0d1c] md:aspect-auto md:h-full md:flex-1">
            <img
              key={currentNode.bg_image}
              src={withBase(currentNode.bg_image)}
              alt={zhDayTitle}
              className="pointer-events-none h-full w-full object-contain transition-opacity duration-500 md:object-cover md:object-left"
            />

            {/* 桌面端左下购物篮浮标（手机端不叠在场景图上，避免遮挡左下角热点） */}
            {basketKeys.length > 0 && (
              <div className="absolute bottom-5 left-5 z-20 hidden items-center gap-2 rounded-full border border-emerald-400/35 bg-[#10142a]/85 px-3.5 py-1.5 text-sm font-semibold text-emerald-200 shadow-lg backdrop-blur-md md:flex">
                <ShoppingBasket className="h-4 w-4 text-emerald-400" />
                <span className="text-xs text-emerald-300/90">购物篮</span>
                <span className="flex items-center gap-1">
                  {basketKeys.map((key) => {
                    const item = basketCatalog[key];
                    if (!item) return null;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSpeakBasketItem(key);
                        }}
                        title={`${item.labelByLang[lang]}（${item.gloss}）· 点击发声`}
                        className="cursor-pointer rounded-full px-1 transition hover:scale-115 hover:bg-white/10"
                      >
                        {item.icon}
                      </button>
                    );
                  })}
                </span>
              </div>
            )}

            {/* 场景实物热点层：精准锚定在便利店视窗内 */}
            {sceneHotspots.length > 0 && (
              <div className="pointer-events-none absolute inset-0 z-20">
                {sceneHotspots.map((hotspot) => {
                  const isUnlocked = Boolean(vocabMap[hotspot.tokenId]);
                  const isInBasket = Boolean(
                    hotspot.addToBasket && basketKeys.includes(hotspot.id)
                  );
                  const isActive = activeHotspotId === hotspot.id;
                  const alignLeft = hotspot.x < 24;
                  const alignRight = hotspot.x > 72;
                  const needsAttention = hotspotAlert && hotspot.addToBasket && !isInBasket;

                  return (
                    <div
                      key={`${currentNode.id}_${hotspot.id}`}
                      style={{ left: `${hotspot.x}%`, top: `${hotspot.y}%` }}
                      className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/* 呼吸光环 */}
                      <span
                        className={`hotspot-ring pointer-events-none absolute inset-0 rounded-full ${
                          needsAttention
                            ? 'bg-amber-400/80 ring-2 ring-amber-300'
                            : isInBasket
                            ? 'bg-emerald-400/45'
                            : isUnlocked
                            ? 'bg-amber-300/35'
                            : 'bg-amber-400/55'
                        }`}
                      />

                      {/* 热点圆标按钮 */}
                      <button
                        type="button"
                        onClick={() => handleHotspotClick(hotspot)}
                        title={`${hotspot.text}（${resolveGloss(hotspot)}）· 点击发声`}
                        aria-label={`${hotspot.text} ${resolveGloss(hotspot)}`}
                        className={`relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border text-lg shadow-[0_6px_20px_rgba(0,0,0,0.6)] backdrop-blur-md transition-transform duration-200 hover:scale-110 active:scale-95 md:h-12 md:w-12 md:text-xl ${
                          isInBasket
                            ? 'border-emerald-300 bg-emerald-500/35 ring-2 ring-emerald-400/50'
                            : isActive
                            ? 'scale-110 border-amber-300 bg-amber-400/40 ring-2 ring-amber-300/70'
                            : needsAttention
                            ? 'scale-110 border-amber-300 bg-amber-500/45 ring-2 ring-amber-300'
                            : isUnlocked
                            ? 'border-amber-200/70 bg-[#10142a]/80'
                            : 'border-amber-300/85 bg-[#10142a]/75'
                        }`}
                      >
                        <span aria-hidden="true">{hotspot.icon}</span>
                        {(isInBasket || isUnlocked) && (
                          <span
                            className={`absolute -right-1 -bottom-1 flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold shadow ${
                              isInBasket
                                ? 'bg-emerald-400 text-slate-950'
                                : 'bg-amber-400 text-slate-950'
                            }`}
                          >
                            <Check className="h-2.5 w-2.5 stroke-[3]" />
                          </span>
                        )}
                      </button>

                      {/* 电脑端：紧贴热点弹出气泡（手机端直接在下方贴边学习面板查词区完整展示，避免遮挡画面或边缘截断） */}
                      {isActive && (
                        <div
                          className={`hidden md:block absolute bottom-full z-30 mb-2.5 w-max max-w-[320px] rounded-2xl border border-amber-300/40 bg-[#0f1329]/95 px-4 py-3 text-left shadow-[0_12px_36px_rgba(0,0,0,0.65)] backdrop-blur-xl ${
                            alignLeft
                              ? 'left-0'
                              : alignRight
                              ? 'right-0'
                              : 'hotspot-bubble left-1/2'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2.5">
                            <div className="flex items-center gap-1.5">
                              <span className="text-lg">{hotspot.icon}</span>
                              <span className="text-base font-bold text-amber-200">
                                <RubyText
                                  text={hotspot.text}
                                  readingGuide={hotspot.reading_guide}
                                  enabled={showReadingGuide}
                                />
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => speakText(hotspot.text, langPack.speechLang, 0.85)}
                              className="cursor-pointer flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-400/15 text-amber-300 transition hover:bg-amber-400/30"
                              aria-label="重读该物品"
                            >
                              <Volume2 className="h-4 w-4" />
                            </button>
                          </div>
                          <div className="mt-1 font-mono text-xs text-slate-300">
                            {hotspot.reading}
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-200">
                              {resolveGloss(hotspot)}
                            </span>
                            {hotspot.addToBasket && (
                              <span className="rounded-full bg-emerald-400/20 px-2.5 py-0.5 font-semibold text-emerald-300">
                                {isInBasket ? collectDoneBadge : collectAddBadge}
                              </span>
                            )}
                          </div>
                          {hotspot.insight && (
                            <div className="mt-2.5 border-t border-white/10 pt-2">
                              <button
                                type="button"
                                onClick={() => setHotspotInsightOpen((open) => !open)}
                                className="cursor-pointer flex w-full items-center justify-between gap-1 py-0.5 text-sm font-semibold text-amber-300 transition hover:text-amber-200"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <Lightbulb className="h-4 w-4" />
                                  规律拆解
                                </span>
                                <ChevronDown
                                  className={`h-4 w-4 transition-transform ${
                                    hotspotInsightOpen ? 'rotate-180' : ''
                                  }`}
                                />
                              </button>
                              {hotspotInsightOpen && (
                                <p className="mt-2 whitespace-normal text-[15px] leading-relaxed text-slate-200">
                                  {hotspot.insight}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 下半区（手机贴边原生学习面板）/ 右侧栏（电脑独立学习面板） */}
          {!cleanView && (
            <section
              onClick={(e) => e.stopPropagation()}
              className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-white/10 bg-[#0d1124] md:h-full md:w-[430px] md:flex-none md:shrink-0 md:border-t-0 md:border-l md:border-white/10 md:bg-[#0e1226]/95 lg:w-[460px]"
            >
              {isCompleted ? (
                /* Day 1 通关结账面板 */
                <div className="flex flex-1 flex-col justify-between p-5 sm:p-6">
                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/25 to-orange-500/25 text-2xl ring-1 ring-amber-400/40">
                        ✨
                      </div>
                      <div>
                        <p className="text-xs font-bold tracking-widest text-amber-400 uppercase">
                          DAY {script.day} COMPLETE
                        </p>
                        <h2 className="text-lg font-bold text-white">{zhDayTitle}</h2>
                      </div>
                    </div>

                    <div className="mt-5 border-y border-white/10 py-4">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-slate-300">{langPack.label} · 已点亮词汇</span>
                        <span className="font-bold text-amber-300">
                          {unlockedCount} / {totalFogCount} ({progressPercent}%)
                        </span>
                      </div>
                      <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500 transition-all duration-500"
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                    </div>

                    {basketKeys.length > 0 && (
                      <div className="border-b border-white/10 py-4">
                        <p className="text-xs font-semibold text-emerald-300">
                          本次选购战利品（点击重听发音）
                        </p>
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {basketKeys.map((key) => {
                            const item = basketCatalog[key];
                            if (!item) return null;
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() => handleSpeakBasketItem(key)}
                                className="cursor-pointer inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-3 py-1 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-400/20"
                              >
                                <span>{item.icon}</span>
                                <span>{item.labelByLang[lang]}</span>
                                <Volume2 className="h-3.5 w-3.5 text-emerald-300" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => setVocabOpen(true)}
                      className="cursor-pointer flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg transition hover:brightness-110"
                    >
                      <BookOpen className="h-4 w-4" />
                      查看词库账本
                    </button>
                    {canGoBack && (
                      <button
                        type="button"
                        onClick={handleGoBack}
                        className="cursor-pointer flex min-h-[46px] items-center justify-center gap-1.5 rounded-2xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-semibold text-slate-200 transition hover:bg-white/10"
                      >
                        <ArrowLeft className="h-4 w-4" />
                        上一幕
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleRestart}
                      className="cursor-pointer flex min-h-[46px] items-center justify-center gap-1.5 rounded-2xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-semibold text-slate-200 transition hover:bg-white/10"
                    >
                      <RotateCcw className="h-4 w-4" />
                      重玩
                    </button>
                  </div>
                </div>
              ) : (
                /* 贴边原生学习面板：无框套框，细分割线划分清晰阅读层级 */
                <div className="flex flex-1 flex-col divide-y divide-white/10">
                  {/* 第 1 层：旁白 + 本句大字外语 + 整句朗读 */}
                  <div className="px-4 py-3.5 sm:px-5 sm:py-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 text-base">
                          {currentNode.speaker}
                        </span>
                        <span className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                          Stage {currentNode.stage} / {maxStage} · {langPack.label}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={handleSpeakLine}
                        className={`cursor-pointer flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                          speaking
                            ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                            : 'border-white/15 bg-white/[0.06] text-slate-200 hover:border-amber-300/40 hover:bg-white/10'
                        }`}
                      >
                        <Volume2
                          className={`h-3.5 w-3.5 ${
                            speaking ? 'animate-pulse text-amber-300' : ''
                          }`}
                        />
                        朗读整句
                      </button>
                    </div>

                    {/* 本句大字外语与语言迷雾词流（去掉内层套框，留足横向空间给大字与注音） */}
                    <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-2 leading-relaxed">
                      {currentNode.tokens.map((token) => {
                        const isUnlocked = !token.fog || Boolean(vocabMap[token.id]);
                        const isFlashing = Boolean(justRevealedIds[token.id]);
                        const isSelected = activeToken?.id === token.id;

                        if (!isUnlocked) {
                          return (
                            <button
                              key={token.id}
                              type="button"
                              onClick={() => handleTokenClick(token)}
                              title="点击拨开语言迷雾并发声"
                              className="fog-chip group cursor-pointer relative inline-flex items-center gap-1.5 rounded-xl border border-orange-400/45 px-3 py-1.5 text-lg font-bold text-transparent transition-transform active:scale-95 sm:text-xl"
                            >
                              <span
                                className="text-base not-italic text-white drop-shadow"
                                aria-hidden="true"
                              >
                                {token.icon}
                              </span>
                              <span className="blur-[6px] select-none text-amber-100/90 transition group-hover:blur-[4px]">
                                {token.text}
                              </span>
                              <Sparkles className="h-3.5 w-3.5 text-amber-300/85" />
                            </button>
                          );
                        }

                        return (
                          <button
                            key={token.id}
                            type="button"
                            onClick={() => handleTokenClick(token)}
                            className={`cursor-pointer inline-flex items-baseline gap-1 rounded-xl px-2.5 py-1 text-xl font-bold transition sm:text-2xl ${
                              isFlashing ? 'just-revealed' : ''
                            } ${
                              token.fog
                                ? isSelected
                                  ? 'bg-amber-400/25 text-amber-200 ring-1 ring-amber-300/75'
                                  : 'bg-amber-400/12 text-amber-100 hover:bg-amber-400/20'
                                : isSelected
                                ? 'bg-white/15 text-white'
                                : 'text-slate-100 hover:bg-white/10'
                            }`}
                          >
                            {token.fog && (
                              <span className="text-sm opacity-90" aria-hidden="true">
                                {token.icon}
                              </span>
                            )}
                            <span>
                              <RubyText
                                text={token.text}
                                readingGuide={token.reading_guide}
                                enabled={showReadingGuide}
                              />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 第 2 层：点击词块/热点后的干净查词与大字号规律拆解区 */}
                  <div className="bg-[#0a0e1f]/75 px-4 py-3 sm:px-5 sm:py-3.5">
                    {activeToken ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="text-lg">{activeToken.icon}</span>
                            <span className="text-base font-bold text-amber-200">
                              <RubyText
                                text={activeToken.text}
                                readingGuide={activeToken.reading_guide}
                                enabled={showReadingGuide}
                              />
                            </span>
                            <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-xs text-slate-200">
                              {activeToken.reading}
                            </span>
                            {resolveGloss(activeToken) && (
                              <span className="text-sm font-semibold text-slate-200">
                                {resolveGloss(activeToken)}
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => speakText(activeToken.text, langPack.speechLang, 0.85)}
                              className="cursor-pointer flex h-8 w-8 items-center justify-center rounded-full bg-amber-400/15 text-amber-300 transition hover:bg-amber-400/25"
                              aria-label="重读该词"
                            >
                              <Volume2 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveToken(null);
                                setActiveHotspotId(null);
                              }}
                              className="cursor-pointer inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2.5 text-xs font-medium text-slate-300 transition hover:bg-white/10 hover:text-white"
                              aria-label="返回整句翻译"
                            >
                              整句
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {activeToken.insight && (
                          <p className="border-l-2 border-amber-400/60 pl-3 text-[15px] leading-relaxed text-slate-200">
                            <span className="mr-1.5 font-bold text-amber-300">💡 规律拆解</span>
                            {activeToken.insight}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {fullSentenceGloss && (
                          <div className="flex items-baseline gap-2">
                            <span className="shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-300">
                              整句意思
                            </span>
                            <p className="text-sm font-medium text-slate-100 sm:text-base">
                              {fullSentenceGloss}
                            </p>
                          </div>
                        )}
                        {activeSceneNote ? (
                          <div className="flex items-baseline gap-2">
                            <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
                              场景
                            </span>
                            <p className="text-xs leading-relaxed text-slate-400">
                              {activeSceneNote}
                            </p>
                          </div>
                        ) : (
                          <p className="flex items-center gap-1.5 text-xs text-slate-400 sm:text-sm">
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                            {hasUnrevealedSentenceFog
                              ? '点上方模糊词块拨开迷雾，或点画面里的实物圆点查词'
                              : '点任意词块可查看发音与规律拆解，或直接选择下方回应'}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 第 3 层（仅货架幕）：购物篮选品进度 */}
                  {requiredBasketCount > 0 && (
                    <div
                      className={`px-4 py-3 transition-colors sm:px-5 ${
                        hotspotAlert
                          ? 'bg-amber-400/15'
                          : basketKeys.length >= requiredBasketCount
                          ? 'bg-emerald-500/10'
                          : 'bg-white/[0.02]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
                        <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                          <ShoppingBasket className="h-4 w-4 text-amber-300" />
                          {collectLabel}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                            basketKeys.length >= requiredBasketCount
                              ? 'bg-emerald-400/20 text-emerald-300'
                              : 'bg-amber-400/20 text-amber-300'
                          }`}
                        >
                          {basketKeys.length} / {requiredBasketCount}
                        </span>
                      </div>

                      {basketKeys.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {basketKeys.map((key) => {
                            const item = basketCatalog[key];
                            if (!item) return null;
                            return (
                              <span
                                key={key}
                                className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/15 py-0.5 pr-1.5 pl-2.5 text-xs font-semibold text-emerald-100"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSpeakBasketItem(key)}
                                  className="cursor-pointer inline-flex items-center gap-1 hover:text-white"
                                  title="点击朗读"
                                >
                                  <span>{item.icon}</span>
                                  <span>{item.labelByLang[lang]}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveBasketItem(key)}
                                  className="cursor-pointer rounded-full p-0.5 text-emerald-200/75 hover:bg-black/25 hover:text-white"
                                  aria-label={`移出${item.gloss}`}
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="mt-1.5 text-xs text-slate-400">{collectHint}</p>
                      )}
                    </div>
                  )}

                  {/* 第 4 层：宽大拇指友好的行动选项按钮（右侧灯泡就近手风琴展开） */}
                  <div className="flex flex-1 flex-col justify-start gap-2.5 px-4 py-3.5 pb-6 sm:px-5 sm:py-4">
                    {currentNode.choices.map((choice) => {
                      const isInsightExpanded = expandedChoiceId === choice.id;
                      return (
                        <div
                          key={choice.id}
                          className={`overflow-hidden rounded-2xl border transition-all ${
                            isInsightExpanded
                              ? 'border-amber-300/55 bg-[#141a36]'
                              : isChoiceLockedByHotspots
                              ? 'border-white/10 bg-white/[0.03] opacity-75 hover:border-amber-400/40'
                              : 'border-white/15 bg-white/[0.06] hover:border-amber-400/60 hover:bg-amber-400/12'
                          }`}
                        >
                          <div className="group flex w-full items-stretch">
                            <button
                              type="button"
                              onClick={() => handleSelectChoice(choice.id)}
                              className="cursor-pointer flex min-h-[60px] flex-1 items-center justify-between gap-3 px-3.5 py-3 text-left active:scale-[0.99] sm:px-4"
                            >
                              <div className="flex items-center gap-3">
                                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#191f3d] text-xl shadow-inner ring-1 ring-white/10 transition group-hover:scale-105 group-hover:ring-amber-400/40">
                                  {choice.gesture}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-baseline gap-2 text-base font-bold text-white">
                                    <span>
                                      <RubyText
                                        text={choice.text}
                                        readingGuide={choice.reading_guide}
                                        enabled={showReadingGuide}
                                      />
                                    </span>
                                    {isChoiceLockedByHotspots && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                                        <Lock className="h-3 w-3" />
                                        需先选 {requiredBasketCount} 件
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
                                    <span className="font-mono text-slate-400 group-hover:text-amber-200/85">
                                      {choice.reading}
                                    </span>
                                    {resolveGloss(choice) && (
                                      <span className="text-slate-300">
                                        · {resolveGloss(choice)}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              {isChoiceLockedByHotspots ? (
                                <Lock className="h-4 w-4 shrink-0 text-amber-400/75" />
                              ) : (
                                <ChevronRight className="h-5 w-5 shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-amber-300" />
                              )}
                            </button>

                            {choice.insight && (
                              <button
                                type="button"
                                onClick={() => handleToggleChoiceInsight(choice)}
                                title={isInsightExpanded ? '收起规律拆解' : '展开规律拆解'}
                                aria-expanded={isInsightExpanded}
                                aria-label={`展开或收起 ${choice.text} 的规律拆解`}
                                className={`cursor-pointer flex min-w-[48px] shrink-0 items-center justify-center border-l border-white/10 px-3 transition ${
                                  isInsightExpanded
                                    ? 'bg-amber-400/25 text-amber-200'
                                    : 'text-amber-300/85 hover:bg-amber-400/15 hover:text-amber-200'
                                }`}
                              >
                                <Lightbulb className="h-4 w-4" />
                              </button>
                            )}
                          </div>

                          {/* 就近手风琴展开面板：试听发音 + 精准词义 + 大字号规律拆解 */}
                          {choice.insight && isInsightExpanded && (
                            <div className="border-t border-amber-300/20 bg-[#0b1024]/90 px-4 py-3">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-amber-200">
                                    {choice.reading}
                                  </span>
                                  {resolveGloss(choice) && (
                                    <span className="font-semibold text-slate-200">
                                      {resolveGloss(choice)}
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    speakText(choice.text, langPack.speechLang, 0.9)
                                  }
                                  className="cursor-pointer inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-amber-300/35 bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-200 transition hover:bg-amber-400/25"
                                  aria-label={`试听 ${choice.text}`}
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                  试听
                                </button>
                              </div>
                              <p className="mt-2.5 text-[15px] leading-relaxed text-slate-200">
                                <span className="mr-1.5 font-bold text-amber-300">
                                  💡 规律拆解
                                </span>
                                {choice.insight}
                              </p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 章节切换抽屉（Day 1 ~ Day 6 完整落地路线图） */}
      {dayMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-start bg-black/60 backdrop-blur-sm"
          onClick={() => setDayMenuOpen(false)}
        >
          <aside
            className="flex h-full w-full max-w-sm flex-col border-r border-white/15 bg-[#0f1328]/95 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div>
                <h3 className="text-base font-bold text-white">✈️ 异国落地 6 天主线</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  从下飞机到深夜便利店，随时切换已上线关卡
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDayMenuOpen(false)}
                className="cursor-pointer rounded-full p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {daysList.map((d) => {
                const isCurrent = d.day === activeDay;
                return (
                  <button
                    key={d.day}
                    type="button"
                    disabled={!d.available}
                    onClick={() => d.available && handleSelectDay(d.day)}
                    className={`flex w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-3 text-left transition ${
                      isCurrent
                        ? 'border-amber-300/60 bg-amber-400/15 text-white'
                        : d.available
                        ? 'cursor-pointer border-white/10 bg-white/[0.04] text-slate-200 hover:border-amber-300/40 hover:bg-white/[0.08]'
                        : 'cursor-not-allowed border-white/5 bg-white/[0.02] text-slate-500 opacity-65'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 text-xl">
                        {d.icon}
                      </span>
                      <div>
                        <div className="flex items-center gap-2 text-sm font-bold">
                          <span>
                            DAY {d.day} · {d.titleZh}
                          </span>
                          {isCurrent && (
                            <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-slate-950">
                              当前
                            </span>
                          )}
                          {!d.available && (
                            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                              制作中
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-400">{d.subtitle}</p>
                      </div>
                    </div>
                    {d.available && <ChevronRight className="h-4 w-4 shrink-0 text-amber-300/80" />}
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      )}

      {/* 个人词库账本抽屉 */}
      {vocabOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-sm"
          onClick={() => setVocabOpen(false)}
        >
          <aside
            className="flex h-full w-full max-w-md flex-col border-l border-white/15 bg-[#0f1328]/95 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-white">
                  <BookOpen className="h-4 w-4 text-amber-400" />
                  已点亮词库 · {langPack.label}
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  已解锁 {unlockedCount} / {totalFogCount} 个核心词（自动保存在本地）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVocabOpen(false)}
                className="cursor-pointer rounded-full p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {unlockedForCurrentLang.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 text-center text-slate-400">
                  <Sparkles className="mb-2 h-6 w-6 text-amber-400/60" />
                  <p className="text-sm">还没有点亮词汇</p>
                  <p className="mt-1 text-xs text-slate-500">
                    在场景中点击实物热点、模糊词块或完成手势交互即可收入账本
                  </p>
                </div>
              ) : (
                unlockedForCurrentLang.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      playChoiceClick();
                      speakText(item.text, langPack.speechLang, 0.88);
                    }}
                    className="cursor-pointer flex w-full items-center justify-between rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left transition hover:border-amber-400/40 hover:bg-white/[0.08]"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-400/15 text-lg">
                        {item.icon}
                      </span>
                      <div>
                        <div className="flex items-center gap-1.5 text-sm font-bold text-white">
                          <span>{item.text}</span>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
                          <span className="font-mono text-slate-400">{item.reading}</span>
                          {resolveGloss(item) && (
                            <span className="text-slate-300">· {resolveGloss(item)}</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <Volume2 className="h-4 w-4 text-amber-300/80" />
                  </button>
                ))
              )}
            </div>

            {unlockedForCurrentLang.length > 0 && (
              <div className="mt-4 border-t border-white/10 pt-3">
                <button
                  type="button"
                  onClick={handleClearCurrentLangVocab}
                  className="cursor-pointer flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  重置 {langPack.label} 词库进度
                </button>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
